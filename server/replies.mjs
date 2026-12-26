import { RequestError } from './api.mjs'
import { limitedJSON } from './discovery.mjs'

export function upstreamError(status, hasMedia = false) {
  if (status === 401 || status === 403) return new RequestError('AI 服务拒绝了令牌，请检查令牌和模型权限', 401)
  if (status === 429) return new RequestError('请求过于频繁或额度不足，请稍后重试', 429)
  if (status === 408 || status === 504) return new RequestError('AI 服务响应超时，请稍后重试', 504)
  if (hasMedia && [400, 413, 415, 422].includes(status))
    return new RequestError('服务商拒绝了图片或附件，请核对格式、数量和大小', 502)
  if ([400, 422].includes(status)) return new RequestError('上游拒绝了此模型或参数组合，请调整模型、联网或思考选项', 502)
  if (status === 404) return new RequestError('上游未提供此模型的请求接口，请核对基础 URL 和模型', 502)
  return new RequestError('AI 服务暂时不可用，请检查地址、模型和服务状态', 502)
}

const failure = /^(?:response\.)?(?:failed|error|incomplete|cancelled|canceled)$/i
function checkFailure(event, data) {
  const response = data?.response
  const error = data?.error || response?.error
  const code = [error?.status, error?.code, data?.status, data?.code, response?.status, response?.code]
    .find(v => /^[45]\d\d$/.test(String(v)))
  if (!data || data.success === false || error || code || data.base_resp?.status_code > 0 ||
    [event, data.type, data.status, response?.status].some(v => typeof v === 'string' && failure.test(v.trim())))
    throw upstreamError(Number(code) || 502)
}

function parseFrame(raw) {
  const lines = raw.split(/\r?\n/)
  const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || ''
  const text = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n').trim()
  if (failure.test(event) && (!text || text === '[DONE]')) throw upstreamError(502)
  if (!text) return
  if (text === '[DONE]') return { event: 'done', data: {} }
  try { return { event, data: JSON.parse(text) } }
  catch { throw new RequestError('AI 输出格式异常，请重试', 502) }
}

async function* frames(response, streaming) {
  if (!streaming) {
    yield { event: 'json', data: await limitedJSON(response, 16 * 1024 * 1024) }
    return
  }
  if (!response.body || !/^text\/event-stream\b/i.test(response.headers.get('content-type') || '')) {
    void response.body?.cancel().catch(() => {})
    throw new RequestError('上游未返回事件流，请尝试关闭流式输出', 502)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const rawEvents = buffer.split(/\r?\n\r?\n/)
      buffer = done ? '' : rawEvents.pop()
      if (buffer.length > 4 * 1024 * 1024) throw new RequestError('AI 输出事件过长', 502)
      for (const raw of rawEvents) {
        const frame = parseFrame(raw)
        if (!frame) continue
        yield frame
        if (frame.event === 'done') return
      }
      if (done) return
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

// Some compatible servers embed a leading <think> block in content. Match only
// at the start, including a tag split across UTF-8/SSE chunks, never in code.
function splitThought(emit) {
  let mode = 'start'
  let pending = ''
  return async (fragment, end = false) => {
    pending += fragment
    if (mode === 'start') {
      const prefix = pending.trimStart()
      if (!end && '<think>'.startsWith(prefix) && prefix !== '<think>') return
      if (prefix.startsWith('<think>')) {
        pending = prefix.slice(7)
        mode = 'thinking'
      } else mode = 'text'
    }
    if (mode === 'thinking') {
      const close = '</think>'
      const pos = pending.indexOf(close)
      if (pos < 0) {
        let keep = end ? 0 : Math.min(close.length - 1, pending.length)
        while (keep && !pending.endsWith(close.slice(0, keep))) keep--
        if (pending.length > keep) await emit({ thinking: pending.slice(0, pending.length - keep) })
        pending = pending.slice(pending.length - keep)
        return
      }
      if (pos) await emit({ thinking: pending.slice(0, pos) })
      pending = pending.slice(pos + close.length)
      mode = 'text'
    }
    if (pending) await emit({ text: pending })
    pending = ''
  }
}

function finishReason(reason) {
  if (!reason || ['stop', 'STOP', 'end_turn', 'stop_sequence', 'tool_calls', 'FINISH_REASON_UNSPECIFIED', 'null'].includes(reason)) return
  if (['length', 'max_tokens', 'MAX_TOKENS', 'max_output_tokens'].includes(reason))
    throw new RequestError('回答达到服务商长度限制，请缩小问题范围后重试', 502)
  throw new RequestError('服务商未能完成回答，请调整内容后重试', 502)
}

export async function decodeReply(response, streaming, emit) {
  let text = '', thinking = '', completed = !streaming
  let pause = false
  let continuationContent
  const continuationBlocks = new Map()
  const partialInputs = new Map()
  const links = new Map()
  const toolCalls = new Map()
  function addSources(items) {
    if (!Array.isArray(items)) return
    for (const item of items) {
      if (typeof item === 'string') {
        if (item.length <= 4096 && /^https?:\/\//i.test(item) && URL.canParse(item) && links.size < 32 && !links.has(item))
          links.set(item, new URL(item).hostname)
        continue
      }
      const source = item?.web ?? item?.url_citation ?? item
      const url = source?.url || source?.uri || source?.link
      if (typeof url !== 'string' || url.length > 4096 || !/^https?:\/\//i.test(url) ||
        !URL.canParse(url) || links.size >= 32) continue
      const title = typeof source.title === 'string' ? source.title.trim().slice(0, 200) : ''
      if (title || !links.has(url)) links.set(url, title || new URL(url).hostname)
      if (Array.isArray(item?.sources)) addSources(item.sources)
      if (Array.isArray(item?.citations)) addSources(item.citations)
    }
  }
  async function push(part) {
    if (part.text) text += part.text
    if (part.thinking) thinking += part.thinking
    if (text.length + thinking.length > 4_000_000) throw new RequestError('模型输出超长，已中止', 502)
    if (streaming) await emit(part)
  }
  const content = splitThought(push)
  const answer = async value => { if (typeof value === 'string' && value) await content(value) }
  const thought = async value => { if (typeof value === 'string' && value) await push({ thinking: value }) }
  async function block(part, readText = true) {
    if (!part) return
    if (readText && part.type === 'thinking') await thought(part.thinking)
    if (readText && ['text', 'output_text'].includes(part.type)) await answer(part.text)
    if (readText && part.type === 'refusal') await answer(part.refusal)
    if (part.type === 'web_search_tool_result') {
      if (part.content?.type === 'web_search_tool_result_error')
        throw new RequestError('服务商未能完成联网搜索', 502)
      addSources(part.content)
    }
    addSources(part.annotations)
    addSources(part.citations)
  }
  for await (const { event, data } of frames(response, streaming)) {
    checkFailure(event, data)
    const kind = data.type || event
    if (event === 'done') { completed = true; break }
    if (kind === 'response.output_text.delta' || kind === 'response.refusal.delta') await answer(data.delta)
    else if (/^response\.reasoning(?:_summary)?_text\.delta$/.test(kind)) await thought(data.delta)
    else if (kind === 'response.output_text.annotation.added') addSources([data.annotation])
    else if (kind === 'response.completed' || Array.isArray(data.output)) {
      const readAnswer = !text
      const readThinking = !thinking
      for (const item of data.response?.output ?? data.output ?? []) {
        if (item.type === 'message') for (const part of item.content ?? []) await block(part, readAnswer)
        if (item.type === 'reasoning' && readThinking) for (const part of item.summary ?? []) await thought(part.text)
        addSources(item.action?.sources)
      }
      if (kind === 'response.completed') completed = true
    } else if (kind === 'content_block_start') {
      if (Number.isSafeInteger(data.index) && data.content_block && typeof data.content_block === 'object')
        continuationBlocks.set(data.index, structuredClone(data.content_block))
      await block(data.content_block)
    }
    else if (kind === 'content_block_delta') {
      const delta = data.delta
      const current = continuationBlocks.get(data.index)
      if (delta?.type === 'thinking_delta') await thought(delta.thinking)
      if (delta?.type === 'text_delta') await answer(delta.text)
      if (delta?.type === 'citations_delta') addSources([delta.citation])
      if (current && delta?.type === 'thinking_delta') current.thinking = (current.thinking || '') + delta.thinking
      if (current && delta?.type === 'signature_delta') current.signature = (current.signature || '') + delta.signature
      if (current && delta?.type === 'text_delta') current.text = (current.text || '') + delta.text
      if (current && delta?.type === 'input_json_delta')
        partialInputs.set(data.index, (partialInputs.get(data.index) || '') + delta.partial_json)
    } else if (kind === 'message_delta') {
      if (data.delta?.stop_reason === 'pause_turn') pause = true
      else finishReason(data.delta?.stop_reason)
    }
    else if (kind === 'message_stop') completed = true
    else if (Array.isArray(data.content)) {
      if (data.stop_reason === 'pause_turn') {
        pause = true
        continuationContent = structuredClone(data.content)
      } else finishReason(data.stop_reason)
      for (const part of data.content) await block(part)
    } else if (data.candidates || data.promptFeedback?.blockReason) {
      const candidate = data.candidates?.[0]
      finishReason(candidate?.finishReason || data.promptFeedback?.blockReason)
      for (const part of candidate?.content?.parts ?? []) await (part.thought ? thought(part.text) : answer(part.text))
      addSources(candidate?.groundingMetadata?.groundingChunks)
      if (candidate?.finishReason === 'STOP') completed = true
    } else {
      const choice = data.choices?.[0] || data.output?.choices?.[0]
      const message = choice?.delta ?? choice?.message
      finishReason(choice?.finish_reason)
      if (['stop', 'tool_calls'].includes(choice?.finish_reason)) completed = true
      await thought(message?.reasoning_content ?? message?.reasoning ?? message?.thinking)
      for (const detail of message?.reasoning_details ?? []) await thought(detail.text)
      if (Array.isArray(message?.content)) {
        for (const part of message.content) await answer(part?.text)
      } else await answer(message?.content ?? data.output?.text)
      addSources(data.web_search)
      addSources(message?.annotations)
      addSources(data.output?.search_info?.search_results)
      for (const tool of message?.server_tool_calls ?? []) {
        addSources(tool?.results)
        for (const call of tool?.calls ?? []) {
          addSources(call?.sources)
          addSources(call?.results)
        }
      }
      for (const [i, tool] of (message?.tool_calls ?? []).entries()) {
        const index = tool.index ?? i
        const item = toolCalls.get(index) || { id: '', type: 'function', function: { name: '', arguments: '' } }
        item.id ||= tool.id
        item.function.name += tool.function?.name || ''
        item.function.arguments += tool.function?.arguments || ''
        toolCalls.set(index, item)
        if (toolCalls.size > 8 || item.function.arguments.length > 128 * 1024) throw upstreamError(502)
      }
    }
  }
  await content('', true)
  if (pause && !continuationContent && continuationBlocks.size) {
    continuationContent = [...continuationBlocks.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value)
    for (const [index, json] of partialInputs) {
      const block = continuationBlocks.get(index)
      try { block.input = JSON.parse(json) }
      catch { throw new RequestError('服务商暂停时返回了不完整的工具参数', 502) }
    }
  }
  if (!completed && !pause) throw new RequestError('AI 输出意外中断，请重试', 502)
  if (pause && !Array.isArray(continuationContent))
    throw new RequestError('服务商暂停了回答，但没有提供可继续的消息内容', 502)
  const sources = Array.from(links, ([url, title]) => ({ url, title }))
  if (!text.trim() && !toolCalls.size) throw new RequestError('AI 服务没有生成正文，请稍后重试', 502)
  return { text, thinking, sources, toolCalls: Array.from(toolCalls.values()), pause, continuationContent }
}
