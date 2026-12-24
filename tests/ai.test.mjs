import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { streamChat } from '../server/ai.mjs'
import { makeServer } from '../server/index.mjs'

function send(port, path, method = 'GET', body, cookie) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }))
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

test('AI configuration is server-side only and OpenAI-compatible replies stream safely', async () => {
  const originalFetch = globalThis.fetch
  let providerRequest
  globalThis.fetch = async (url, options) => {
    providerRequest = { url, options, body: JSON.parse(options.body) }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n'))
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"，星舟。"}}]}\n\n'))
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
        controller.close()
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const server = await makeServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  try {
    const setup = await send(port, '/api/setup', 'POST', { password: 'personal-test-password' })
    const cookie = setup.cookie
    await send(port, '/api/ai-config', 'PUT', { baseUrl: 'https://api.openai.com/v1', model: 'test-model', apiKey: 'test-secret-value' }, cookie)
    const status = await send(port, '/api/ai/status', 'GET', undefined, cookie)
    assert.equal(status.status, 200)
    assert.deepEqual(JSON.parse(status.text), {
      ready: true, provider: 'OpenAI', model: 'test-model', reason: null,
    })
    assert.ok(!status.text.includes('test-secret-value'))

    const result = await send(port, '/api/ai/chat', 'POST', {
      messages: [{ role: 'user', content: '推荐一个协作工具' }],
      context: '飞书｜https://www.feishu.cn｜协作平台',
    }, cookie)
    assert.equal(result.status, 200)
    assert.match(result.type, /text\/event-stream/)
    assert.match(result.text, /你好/)
    assert.match(result.text, /星舟/)
    assert.match(result.text, /"done":true/)
    assert.equal(providerRequest.url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(providerRequest.options.headers.Authorization, 'Bearer test-secret-value')
    assert.equal(providerRequest.body.stream, true)
    assert.match(providerRequest.body.messages[0].content, /飞书/)
    assert.ok(!result.text.includes('test-secret-value'))
  } finally {
    globalThis.fetch = originalFetch
    server.close()
  }
})

test('AI rejects requests without configured credentials and validates prompt size', async () => {
  const server = await makeServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  try {
    const setup = await send(port, '/api/setup', 'POST', { password: 'personal-test-password' })
    assert.equal(JSON.parse((await send(port, '/api/ai/status', 'GET', undefined, setup.cookie)).text).ready, false)
    const missing = await send(port, '/api/ai/chat', 'POST', {
      messages: [{ role: 'user', content: '你好' }],
    }, setup.cookie)
    assert.equal(missing.status, 503)
    assert.match(missing.text, /未配置密钥/)
  } finally {
    server.close()
  }
})

test('AI upstream timeouts finish the local SSE response with an actionable error', async () => {
  class MockResponse extends EventEmitter {
    headersSent = false
    writableEnded = false
    chunks = []
    writeHead(status) {
      this.statusCode = status
      this.headersSent = true
    }
    write(chunk) {
      this.chunks.push(chunk)
      return true
    }
    end() {
      this.writableEnded = true
    }
  }
  const req = { socket: { remoteAddress: `timeout-${Date.now()}` } }
  const res = new MockResponse()
  const env = {
    AI_API_KEY: 'timeout-test-key',
    AI_BASE_URL: 'https://api.openai.com/v1',
    AI_MODEL: 'timeout-test-model',
  }
  const fetcher = async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
  await streamChat(
    req,
    res,
    { messages: [{ role: 'user', content: '请给出一个简短建议' }] },
    env,
    fetcher,
    15,
  )
  assert.equal(res.statusCode, 200)
  assert.equal(res.writableEnded, true)
  assert.match(res.chunks.join(''), /AI 服务响应超时/)
  assert.doesNotMatch(res.chunks.join(''), /"done":true/)
})
