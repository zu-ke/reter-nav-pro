import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeServer } from '../server/index.mjs'
import { capabilities, defaults, validOptions } from '../server/providers.mjs'
import { upstreamRequest } from '../server/requests.mjs'
import { discoverModels } from '../server/discovery.mjs'
import { decodeReply } from '../server/replies.mjs'
import { prompt } from '../server/prompt.mjs'
import { aiConfig, streamChat } from '../server/ai.mjs'

const apiKey = 'fake-token-for-tests-only'
const baseUrl = 'https://gateway.invalid/v1'
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const user = content => ({ role: 'user', content })
const image = { type: 'image_url', image_url: { url: png } }
const file = (name, content, mime = 'text/plain') => ({
  type: 'file', file: { name, data: `data:${mime};base64,${Buffer.from(content).toString('base64')}` },
})
const pdf = file('report.pdf', '%PDF-1.7\n/Type /Page\n%%EOF', 'application/pdf')
const options = { ...defaults, search: true, thinking: 'enabled', effort: 'high' }
function build(model, prefs = {}, content = '问题', url = baseUrl) {
  const config = { model, apiKey, baseUrl: url }
  const caps = capabilities(config)
  const opts = { ...defaults, ...prefs }
  assert.ok(validOptions(opts, caps), model)
  const result = upstreamRequest(config, caps, prompt({ messages: [user(content)] }, caps), opts)
  assert.ok(!result.url.includes(apiKey))
  return result
}

test('gateway routing selects Responses, Messages and Gemini native parts without moving origins', () => {
  const input = [image, pdf, file('测试.md', '资料')]
  const gpt = build('gpt-5.4', options, input)
  assert.equal(gpt.url, `${baseUrl}/responses`)
  assert.deepEqual(gpt.body.reasoning, { effort: 'high', summary: 'auto' })
  assert.equal(gpt.body.tools[0].type, 'web_search')
  assert.equal(gpt.body.store, false)
  assert.deepEqual(gpt.body.input[0].content.map(p => p.type), ['input_image', 'input_file', 'input_text'])
  const claude = build('claude-opus-4-6', { ...options, thinking: 'adaptive' }, input)
  assert.equal(claude.url, `${baseUrl}/messages`)
  assert.equal(claude.headers['x-api-key'], apiKey)
  assert.equal(claude.body.tools[0].name, 'web_search')
  assert.equal(claude.body.messages[0].content[1].source.media_type, 'application/pdf')
  assert.equal(claude.body.output_config.effort, 'high')
  const gemini = build('gemini-3.1-pro-preview', { ...options, stream: false }, input)
  assert.equal(gemini.url, 'https://gateway.invalid/v1beta/models/gemini-3.1-pro-preview:generateContent')
  assert.equal(gemini.headers['x-goog-api-key'], apiKey)
  assert.ok(gemini.body.tools[0].google_search)
  assert.equal(gemini.body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH')
  assert.equal(gemini.body.contents[0].parts[0].inlineData.mimeType, 'image/png')
  assert.match(build('gemini-2.5-flash', { thinking: 'disabled' }).url, /:streamGenerateContent\?alt=sse$/)
})

test('native DeepSeek, Qwen, MiniMax, Kimi and GLM switches are provider-specific', () => {
  const ds = build('deepseek-flash', options, [image])
  assert.equal(ds.body.tools[0].type, 'deepseek_web_search')
  assert.equal(ds.body.reasoning_effort, 'high')
  const mm = build('MiniMax-M3.1-Flash', { thinking: 'adaptive', effort: 'high' }, [image])
  assert.equal(mm.body.thinking.type, 'adaptive')
  assert.equal(mm.body.reasoning_effort, 'high')
  assert.equal(build('MiniMax-M2.5').body.reasoning_split, true)
  const q = build('qwen3.5-plus', options, [image], 'https://dashscope.aliyuncs.com')
  assert.match(q.url, /multimodal-generation\/generation$/)
  assert.equal(q.headers['X-DashScope-SSE'], 'enable')
  assert.equal(q.body.parameters.enable_search, true)
  assert.equal(q.body.parameters.thinking_budget, 8192)
  assert.equal(q.body.input.messages.at(-1).content[0].image, png)
  assert.ok(build('qwen3.5-plus', options).body.enable_thinking)
  const kimi = build('kimi-k2.5', { search: true })
  assert.equal(kimi.body.tools[0].function.name, '$web_search')
  assert.equal(kimi.body.thinking.type, 'disabled')
  assert.equal(build('kimi-k3.1-pro', options).body.tools[0].type, 'web_search')
  const glm = build('glm-4.6v', { search: true, thinking: 'disabled' }, [image], 'https://open.bigmodel.cn')
  assert.match(glm.url, /api\/paas\/v4\/chat\/completions$/)
  assert.equal(glm.body.thinking.type, 'disabled')
  assert.ok(glm.body.tools[0].web_search.enable)
  assert.equal(validOptions({ ...defaults, search: true }, capabilities({ baseUrl, model: 'MiniMax-M2' })), false)
})

test('legacy gateways keep Chat Completions even for models named after native providers', () => {
  for (const model of ['gpt-5.4', 'claude-sonnet-4-6', 'gemini-3.1-pro-preview']) {
    const config = aiConfig({ baseUrl, apiKey, model })
    assert.equal(config.protocol, 'chat')
    assert.match(upstreamRequest(config, capabilities(config), [user('问题')], defaults).url, /\/chat\/completions$/)
  }
  assert.equal(aiConfig({ baseUrl: 'https://api.anthropic.com', apiKey, model: 'claude-sonnet-4-6' }).protocol, undefined)
})

test('Claude 5.5 thinking controls only expose modes accepted by each model', () => {
  const sonnet = capabilities({ baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5' })
  const opus = capabilities({ baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' })
  const haiku = capabilities({ baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5' })
  assert.deepEqual(sonnet.thinking, ['adaptive', 'between_tools'])
  assert.deepEqual(opus.thinking, ['adaptive'])
  assert.deepEqual(haiku.thinking, ['adaptive', 'disabled'])
  assert.equal(validOptions({ ...defaults, thinking: 'disabled' }, sonnet), false)
  assert.equal(validOptions({ ...defaults, thinking: 'between_tools' }, sonnet), true)
  assert.equal(validOptions({ ...defaults, thinking: 'disabled' }, opus), false)
})

test('inline counts, document support and byte validation are enforced on the server', () => {
  for (const [model, count] of [['gpt-5.4', 1500], ['gemini-2.5-flash', 3600], ['claude-sonnet-4-5', 100],
    ['deepseek-flash', 600], ['qwen3-vl-plus', 250], ['MiniMax-M3', 200]]) {
    const caps = capabilities({ baseUrl, model })
    assert.equal(caps.maxImages, count)
    assert.throws(() => prompt({ messages: [user(Array(count + 1).fill(image))] }, caps), /最多/)
  }
  assert.equal(build('kimi-k2.5', {}, Array(4).fill(image)).body.messages.at(-1).content.length, 4)
  const caps = capabilities({ baseUrl, model: 'deepseek-chat' })
  for (const bad of [image, pdf, file('x.txt', 'a\0'), file('a/b.txt', 'test'), file('a.md', ''), file('a.txt', 'a'.repeat(1048577))]) {
    assert.throws(() => prompt({ messages: [user([bad])] }, caps))
  }
  assert.throws(() => build('gpt-4o', {}, [file('invalid.pdf', 'abc', 'application/pdf')]), /PDF/)
  assert.match(build('deepseek-chat', {}, [file('a.md', '# 标题')]).body.messages.at(-1).content, /# 标题/)
})

function sse(parts) {
  const raw = parts.map(value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`).join('')
  const bytes = new TextEncoder().encode(raw)
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7))
      controller.close()
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
}
const chunk = (content, extra = {}) => ({ choices: [{ delta: { content, ...extra } }] })

test('SSE fragments split across UTF-8, thinking and citations are decoded once, errors stay errors', async () => {
  const source = { url: 'https://source.test/', title: '来源' }
  for (const frames of [
    [chunk('<thi'), chunk('nk>摘要</th'), chunk('ink>**回答**'), '[DONE]'],
    [chunk('', { reasoning_content: '摘要' }), chunk('**回答**'), '[DONE]'],
    [{ type: 'response.reasoning_summary_text.delta', delta: '摘要' },
      { type: 'response.output_text.delta', delta: '**回答**' },
      { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: '**回答**' }] }] } }],
    [{ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '摘要' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '**回答**' } }, { type: 'message_stop' }],
    [{ candidates: [{ content: { parts: [{ text: '摘要', thought: true }, { text: '**回答**' }] }, finishReason: 'STOP' }] }],
    [{ output: { choices: [{ message: { reasoning_content: '摘要', content: [{ text: '**回答**' }] }, finish_reason: 'stop' }] } }],
  ]) {
    const events = []
    const result = await decodeReply(sse(frames), true, x => events.push(x))
    assert.equal(result.thinking, '摘要')
    assert.equal(result.text, '**回答**')
    assert.equal(events.map(x => x.text).join(''), result.text)
    assert.equal(events.map(x => x.thinking).join(''), result.thinking)
  }
  const gemini = await decodeReply(Response.json({ candidates: [{ content: { parts: [{ text: '正文' }] },
    groundingMetadata: { groundingChunks: [{ web: { uri: source.url, title: source.title } }, { web: { uri: 'javascript:void(0)' } }] } }] }), false)
  assert.deepEqual(gemini.sources, [source])
  await assert.rejects(decodeReply(sse([chunk('开头'), { type: 'response.failed' }, '[DONE]']), true, () => {}))
  await assert.rejects(decodeReply(sse([chunk('开头')]), true, () => {}))
  await assert.rejects(decodeReply(Response.json({ candidates: [{ finishReason: 'SAFETY' }] }), false))
})

test('model discovery handles native headers, pagination, duplicate or irrelevant models and same-origin credentials', async () => {
  const seen = []
  const signal = AbortSignal.timeout(5000)
  const result = await discoverModels({ baseUrl: 'https://generativelanguage.googleapis.com', apiKey }, {}, async (url, init) => {
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers['x-goog-api-key'], apiKey)
    seen.push(url)
    return Response.json(seen.length === 1
      ? { models: [{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'two' }
      : { models: [{ name: 'models/gemini-2.5-pro' }, { name: 'models/gemini-2.5-flash' }] })
  }, signal)
  assert.equal(seen[1], 'https://generativelanguage.googleapis.com/v1beta/models?pageToken=two')
  assert.deepEqual(result.models.map(m => m.id), ['gemini-2.5-pro', 'gemini-2.5-flash'])
  const claude = await discoverModels({ baseUrl: 'https://api.anthropic.com', apiKey }, {}, async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/models')
    assert.equal(init.headers['x-api-key'], apiKey)
    return Response.json({ data: [
      { id: 'claude-sonnet-5-5', capabilities: {
        thinking: { supported: true, types: { adaptive: true, between_tools: true, disabled: false, enabled: false } },
        effort: { low: true, medium: true, high: true, xhigh: false, max: false },
        web_search: { supported: true }, vision: { supported: true },
      } },
      { id: apiKey }, { id: 'text-embedding-3-small' },
    ] })
  }, signal)
  assert.deepEqual(claude.models.map(m => m.id), ['claude-sonnet-5-5'])
  assert.deepEqual(claude.models[0].capabilities.thinking, ['adaptive', 'between_tools'])
  assert.deepEqual(claude.models[0].capabilities.efforts, ['low', 'medium', 'high'])
  assert.equal(claude.models[0].capabilities.maxImages, 600)
  await assert.rejects(discoverModels({ baseUrl: 'https://other.invalid' }, { baseUrl, apiKey }, () => assert.fail(), signal), /令牌/)
  await assert.rejects(discoverModels({ baseUrl }, { baseUrl, apiKey }, () => Response.json({ error: { message: apiKey } }, { status: 401 }), signal), /令牌无效/)
})

test('DashScope MaaS discovers output.models across page_no pages', async () => {
  const seen = []
  const result = await discoverModels({
    baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1', apiKey,
  }, {}, async (url, init) => {
    const parsed = new URL(url)
    assert.equal(init.headers.Authorization, `Bearer ${apiKey}`)
    seen.push([parsed.pathname, parsed.searchParams.get('page_no'), parsed.searchParams.get('page_size')])
    return Response.json(seen.length === 1
      ? { output: { total: 3, page_no: 1, page_size: 2, models: [{ model: 'qwen3.5-plus' }, { model: 'qwen3.5-flash' }] } }
      : { output: { total: 3, page_no: 2, page_size: 2, models: [{ model: 'qwen3.5-plus' }, { model: 'qwen3.5-vl' }] } })
  }, AbortSignal.timeout(5000))
  assert.deepEqual(seen, [
    ['/api/v1/models', '1', '100'],
    ['/api/v1/models', '2', '100'],
  ])
  assert.deepEqual(result.models.map(item => item.id), ['qwen3.5-plus', 'qwen3.5-flash', 'qwen3.5-vl'])
  assert.equal(result.models[0].capabilities.protocol, 'chat')
})

test('Claude pause_turn resumes with the exact assistant content blocks', async () => {
  const calls = []
  const responses = [
    Response.json({ stop_reason: 'pause_turn', content: [
      { type: 'thinking', thinking: 'private reasoning', signature: 'signed-block' },
      { type: 'text', text: 'First part.' },
    ] }),
    Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: ' Continued.' }] }),
  ]
  class FakeResponse extends (await import('node:events')).EventEmitter {
    writableEnded = false
    writeHead() {}
    write() { return true }
    end(body) { this.body = body; this.writableEnded = true }
    flushHeaders() {}
  }
  const response = new FakeResponse()
  const req = { socket: { remoteAddress: '127.0.0.1' } }
  await streamChat(req, response, {
    options: { ...defaults, stream: false },
    messages: [user('继续写作')],
  }, { baseUrl: 'https://api.anthropic.com', apiKey, model: 'claude-sonnet-4-6' },
  async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return responses.shift()
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages')
  assert.deepEqual(calls[1].body.messages.at(-1), {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'private reasoning', signature: 'signed-block' },
      { type: 'text', text: 'First part.' },
    ],
  })
  assert.deepEqual(JSON.parse(response.body), {
    done: true, text: 'First part. Continued.', thinking: 'private reasoning', sources: [],
  })
})

test('streaming Claude pause_turn preserves signatures and completed server tool inputs', async () => {
  const events = []
  const paused = await decodeReply(sse([
    { type: 'content_block_start', index: 0, content_block: {
      type: 'thinking', thinking: 'summary', signature: 'signature-part',
    } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: '-tail' } },
    { type: 'content_block_start', index: 1, content_block: {
      type: 'server_tool_use', id: 'toolu_1', name: 'web_search', input: {},
    } },
    { type: 'content_block_delta', index: 1, delta: {
      type: 'input_json_delta', partial_json: '{"query":"source"}',
    } },
    { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Searching.' } },
    { type: 'message_delta', delta: { stop_reason: 'pause_turn' } },
    { type: 'message_stop' },
  ]), true, part => events.push(part))
  assert.equal(paused.pause, true)
  assert.deepEqual(paused.continuationContent, [
    { type: 'thinking', thinking: 'summary', signature: 'signature-part-tail' },
    { type: 'server_tool_use', id: 'toolu_1', name: 'web_search', input: { query: 'source' } },
    { type: 'text', text: 'Searching.' },
  ])
  assert.equal(events.map(part => part.text || '').join(''), 'Searching.')
})

test('DeepSeek server-side search sources survive nested calls in JSON and SSE replies', async () => {
  const nested = { server_tool_calls: [{ calls: [{ sources: [
    { url: 'https://docs.example.test/a', title: 'A source' },
    { url: 'https://docs.example.test/b', title: 'B source' },
  ] }] }] }
  const json = await decodeReply(Response.json({ choices: [{ message: { content: 'answer', ...nested } }] }), false)
  assert.deepEqual(json.sources, [
    { url: 'https://docs.example.test/a', title: 'A source' },
    { url: 'https://docs.example.test/b', title: 'B source' },
  ])
  const events = []
  const streamed = await decodeReply(sse([chunk('answer', nested), '[DONE]']), true, part => events.push(part))
  assert.deepEqual(streamed.sources, json.sources)
})

test('only admin can discover models, save per-model preferences and request a nonstreaming response after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'reter-ai-'))
  let server, cookie = '', origin
  const requests = []
  const fetcher = async (url, init) => {
    requests.push({ url, init })
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'gpt-5.4' }] })
    return Response.json({ output: [{ type: 'reasoning', summary: [{ text: '分析摘要' }] },
      { type: 'message', content: [{ type: 'output_text', text: '**结果**' }] }] })
  }
  const start = async () => {
    server = await makeServer({ file: join(dir, 'db.sqlite'), fetcher, legacyEnv: {} })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = `http://127.0.0.1:${server.address().port}/api/`
  }
  const stop = () => new Promise(resolve => server.close(resolve))
  t.after(async () => { if (server.listening) await stop(); rmSync(dir, { recursive: true, force: true }) })
  const call = async (path, method = 'GET', data, status = 200) => {
    const response = await fetch(origin + path, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    const raw = await response.text()
    assert.ok(!raw.includes(apiKey))
    assert.equal(response.status, status, raw.slice(0, 100))
    return JSON.parse(raw)
  }
  await start()
  await call('ai/models', 'POST', { baseUrl, apiKey }, 401)
  await call('ai/options', 'PUT', {}, 401)
  await call('setup', 'POST', { password: 'isolated-test-password' })
  const list = await call('ai/models', 'POST', { baseUrl, apiKey })
  assert.equal(list.models[0].id, 'gpt-5.4')
  await call('ai-config', 'PUT', { baseUrl, apiKey, model: 'gpt-5.4' })
  await call('ai/models', 'POST', { baseUrl })
  await call('ai/models', 'POST', { baseUrl: 'https://other.invalid/v1' }, 400)
  assert.equal(requests.length, 2)
  const status = await call('ai/status?details=1')
  const prefs = { ...options, stream: false }
  const mutation = { revision: status.revision, version: status.version, options: prefs }
  await call('ai/options', 'PUT', mutation)
  await call('ai/options', 'PUT', mutation, 409)
  await stop()
  await start()
  assert.deepEqual((await call('ai/status?details=1')).options, prefs)
  const body = await call('ai/chat', 'POST', { messages: [user('测试')] })
  assert.deepEqual(body, { done: true, text: '**结果**', thinking: '分析摘要', sources: [] })
  assert.equal(JSON.parse(requests.at(-1).init.body).stream, false)
  await call('ai-config', 'PUT', { baseUrl, model: 'claude-sonnet-4-6' })
  assert.deepEqual((await call('ai/status?details=1')).options, defaults)
  await call('ai/chat', 'POST', { revision: status.revision, messages: [user('旧请求')] }, 409)
})
