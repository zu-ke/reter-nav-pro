import { once } from 'node:events'
import { RequestError, aiBaseUrl } from './api.mjs'
import { capabilities, defaults, serviceFamily, validOptions } from './providers.mjs'
import { prompt } from './prompt.mjs'
import { upstreamRequest } from './requests.mjs'
import { decodeReply, upstreamError } from './replies.mjs'

const minute = 60_000
const calls = new Map()

function checkRate(req) {
  const ip = req.socket.remoteAddress || 'unknown'
  const now = Date.now()
  const recent = (calls.get(ip) || []).filter((time) => time > now - minute)
  if (recent.length >= 18) throw new RequestError('AI 请求较频繁，请稍后再试', 429)
  calls.set(ip, [...recent, now])
  if (calls.size > 1000) {
    for (const [key, values] of calls) {
      if (!values.some((time) => time > now - minute)) calls.delete(key)
    }
  }
}

export function aiConfig(env = process.env) {
  const baseUrl = env.baseUrl || env.AI_BASE_URL || env.OPENAI_BASE_URL || 'https://api.openai.com/v1'
  const model = (env.model || env.AI_MODEL || env.OPENAI_MODEL || '').trim()
  const apiKey = (env.apiKey || env.AI_API_KEY || env.OPENAI_API_KEY || '').trim()
  // Older saved gateway records did not store a protocol. Keep their original
  // Chat Completions route even when the selected model is named gpt-*, claude-*,
  // or gemini-*. New records persist an explicit protocol when saved.
  const legacyProtocol = env.protocol ? undefined
    : serviceFamily(new URL(baseUrl).hostname) === 'compatible' ? 'chat' : undefined
  return { baseUrl, model, apiKey, protocol: env.protocol || legacyProtocol, vision: env.vision === true, modelInfo: env.modelInfo }
}

export function aiStatus(env = process.env, details = false) {
  const config = aiConfig(env)
  const { baseUrl, model, apiKey } = config
  let reason = null
  let caps
  try {
    aiBaseUrl(baseUrl)
    caps = capabilities(config)
  } catch { reason = 'invalid-endpoint' }
  if (!model || model.length > 120 || /[\r\n]/.test(model)) reason = 'missing-model'
  if (!/^[\x21-\x7e]{1,500}$/.test(apiKey)) reason = 'missing-key'
  return {
    ready: !reason, provider: caps?.provider || 'AI', model: model || null, reason,
    ...(!reason && caps.maxImages !== 0 ? { vision: true } : {}),
    ...(details && !reason ? { capabilities: caps } : {}),
  }
}

function appendKimiResults(body, result) {
  const { text, toolCalls } = result
  // This provider's built-in function passes the opaque result back to the
  // same host. No client-side function calls, URLs, or model-supplied code run.
  const replies = toolCalls.map(call => {
    if (!call.id || call.function.name !== '$web_search' || !call.function.arguments)
      throw upstreamError(502)
    return { role: 'tool', tool_call_id: call.id, name: '$web_search', content: call.function.arguments }
  })
  body.messages.push({ role: 'assistant', content: text || null, tool_calls: toolCalls }, ...replies)
}

export async function streamChat(req, res, input, env = process.env, fetcher = fetch, timeoutMs = 180_000) {
  const config = aiConfig(env)
  const { reason, capabilities: caps } = aiStatus(config, true)
  if (reason === 'missing-key') throw new RequestError('AI 尚未配置密钥或令牌格式无效，请在管理中配置', 503)
  if (reason === 'missing-model') throw new RequestError('尚未选择 AI 模型，请在管理中配置', 503)
  if (reason) throw new RequestError('请检查 AI 服务的 HTTPS 地址和标准端口', 503)
  const messages = prompt(input, caps)
  if (input.options !== undefined && (!input.options || typeof input.options !== 'object' || Array.isArray(input.options)))
    throw new RequestError('对话选项无效')
  const options = { ...defaults, ...input.options }
  if (input.stream !== undefined) options.stream = input.stream
  if (!validOptions(options, caps)) throw new RequestError('此模型不支持所选对话选项，请重新选择')
  const hasMedia = messages.some(m => Array.isArray(m.content))
  const request = upstreamRequest(config, caps, messages, options)
  checkRate(req)
  const controller = new AbortController()
  let resumedText = ''
  let resumedThinking = ''
  const resumedSources = new Map()
  let disconnected = false, timedOut = false
  const timeout = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  const onClose = () => {
    if (!res.writableEnded) {
      disconnected = true
      controller.abort()
    }
  }
  res.on('close', onClose)
  const send = async part => {
    if (!res.write(`data: ${JSON.stringify(part)}\n\n`))
      await once(res, 'drain', { signal: controller.signal })
  }
  try {
    for (let round = 0; round < 5; round++) {
      const body = JSON.stringify(request.body)
      if (Buffer.byteLength(body) > caps.maxBytes) throw new RequestError('请求总大小超过服务商限制，请减少附件', 413)
      const response = await fetcher(request.url, {
        method: 'POST', headers: request.headers, body, signal: controller.signal, redirect: 'error',
      })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw upstreamError(response.status, hasMedia)
      }
      if (options.stream && !res.headersSent) {
        if (!/^text\/event-stream\b/i.test(response.headers.get('content-type') || '')) {
          void response.body?.cancel().catch(() => {})
          throw new RequestError('上游未返回事件流，请尝试关闭流式输出', 502)
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff',
        })
        res.flushHeaders?.()
      }
      const result = await decodeReply(response, options.stream, send)
      controller.signal.throwIfAborted()
      if (result.toolCalls.length) {
        if (!options.search || caps.family !== 'kimi' || caps.protocol !== 'chat' || round === 4)
          throw new RequestError('模型没有完成联网搜索，请重新提问', 502)
        appendKimiResults(request.body, result)
        continue
      }
      if (result.pause) {
        if (caps.family !== 'anthropic' || round === 4 || !result.continuationContent)
          throw new RequestError('服务商暂停了回答，请重新提问', 502)
        resumedText += result.text
        resumedThinking += result.thinking
        for (const source of result.sources) resumedSources.set(source.url, source)
        request.body.messages.push({ role: 'assistant', content: result.continuationContent })
        continue
      }
      const text = resumedText + result.text
      const thinking = resumedThinking + result.thinking
      for (const source of result.sources) resumedSources.set(source.url, source)
      const sources = [...resumedSources.values()]
      if (!options.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        return res.end(JSON.stringify({ text, thinking, sources, done: true }))
      }
      if (sources.length) await send({ sources })
      await send({ done: true })
      return res.end()
    }
  } catch (error) {
    if (disconnected) return
    const safe = timedOut ? upstreamError(504) : error instanceof RequestError ? error
      : new RequestError('连接 AI 服务失败，请检查服务地址和网络', 502)
    if (!res.headersSent) throw safe
    res.write(`data: ${JSON.stringify({ error: safe.message, status: safe.status })}\n\n`)
    res.end()
  } finally {
    clearTimeout(timeout)
    res.off('close', onClose)
  }
}
