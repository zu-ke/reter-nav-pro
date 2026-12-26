import { RequestError } from './api.mjs'
import { authHeaders, baseFor, serviceFamily } from './providers.mjs'

function parts(content) {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content
}

function inline(part) {
  const url = part.type === 'file' ? part.file.data : part.image_url.url
  return { mimeType: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1) }
}

function responses(model, messages, caps, options) {
  const input = messages.slice(1).map(({ role, content }) => ({
    role,
    content: parts(content).map(part => {
      if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url.url }
      if (part.type === 'file') return { type: 'input_file', filename: part.file.name, file_data: part.file.data }
      return { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
    }),
  }))
  const body = { model, instructions: messages[0].content, input, stream: options.stream, store: false }
  if (options.search) {
    if (options.effort === 'minimal') throw new RequestError('联网搜索需要更高的思考程度')
    body.tools = [{ type: 'web_search' }]
    body.include = ['web_search_call.action.sources']
  }
  const effort = options.thinking === 'disabled' ? 'none'
    : options.effort !== 'auto' ? options.effort
    : options.thinking === 'enabled' ? (caps.efforts.includes('medium') ? 'medium' : 'high') : undefined
  if (caps.thinking.length) {
    const reasoning = {}
    if (effort) reasoning.effort = effort
    if (effort !== 'none' && caps.family === 'openai' && !/(?:^|\/)o1/.test(model)) reasoning.summary = 'auto'
    if (Object.keys(reasoning).length) body.reasoning = reasoning
  }
  return body
}

function claude(model, messages, caps, options) {
  const body = {
    model, system: messages[0].content, stream: options.stream, max_tokens: 8192,
    messages: messages.slice(1).map(({ role, content }) => ({
      role,
      content: typeof content === 'string' ? content : content.map(part => {
        if (part.type === 'text') return part
        const { data, mimeType } = inline(part)
        return {
          type: part.type === 'file' ? 'document' : 'image',
          source: { type: 'base64', media_type: mimeType, data },
        }
      }),
    })),
  }
  if (options.search) body.tools = [{ name: 'web_search', type: 'web_search_20250305' }]
  const mode = options.thinking === 'auto' && options.effort !== 'auto' ? caps.thinking[0] : options.thinking
  if (mode === 'enabled') {
    const budget = { low: 1024, medium: 4096, high: 8192, max: 16384 }[options.effort] ?? 4096
    body.thinking = { type: 'enabled', budget_tokens: budget }
    body.max_tokens += budget
  } else if (mode !== 'auto') {
    body.thinking = { type: mode }
    if (mode === 'adaptive' && /(?:opus|sonnet)-(?:4-[7-9]|[5-9])|fable|mythos/i.test(model)) body.thinking.display = 'summarized'
    if (mode === 'adaptive' && options.effort !== 'auto') body.output_config = { effort: options.effort }
  }
  return body
}

function gemini(model, messages, caps, options) {
  const body = {
    systemInstruction: { parts: [{ text: messages[0].content }] },
    contents: messages.slice(1).map(({ role, content }) => ({
      role: role === 'assistant' ? 'model' : 'user',
      parts: parts(content).map(part => part.type === 'text' ? { text: part.text } : { inlineData: inline(part) }),
    })),
  }
  if (options.search) body.tools = [{ google_search: {} }]
  if (caps.thinking.length) {
    const thinkingConfig = { includeThoughts: options.thinking !== 'disabled' }
    if (options.thinking === 'disabled') thinkingConfig.thinkingBudget = 0
    else if (options.effort !== 'auto') {
      if (/gemini-2\.5/i.test(model))
        thinkingConfig.thinkingBudget = { low: 1024, medium: 4096, high: 16384 }[options.effort]
      else thinkingConfig.thinkingLevel = options.effort.toUpperCase()
    }
    body.generationConfig = { thinkingConfig }
  }
  return body
}

function qwenOptions(options) {
  const params = {}
  if (options.search) params.enable_search = true
  if (options.thinking !== 'auto' || options.effort !== 'auto') params.enable_thinking = options.thinking !== 'disabled'
  if (options.effort !== 'auto') params.thinking_budget = { low: 1024, medium: 4096, high: 8192 }[options.effort]
  return params
}

function chat(model, messages, caps, options) {
  const body = { model, messages, stream: options.stream }
  const { thinking, effort, search } = options
  switch (caps.family) {
    case 'deepseek':
      if (thinking !== 'auto' || effort !== 'auto') body.thinking = { type: thinking === 'disabled' ? 'disabled' : 'enabled' }
      if (effort !== 'auto') body.reasoning_effort = effort
      if (search) body.tools = [{ type: 'deepseek_web_search' }]
      break
    case 'minimax':
      if (thinking !== 'auto') body.thinking = { type: thinking }
      if (effort !== 'auto') body.reasoning_effort = effort
      if (/-m2/i.test(model)) body.reasoning_split = true
      break
    case 'qwen':
      Object.assign(body, qwenOptions(options))
      break
    case 'glm':
      if (thinking !== 'auto') body.thinking = { type: thinking }
      if (effort !== 'auto') body.reasoning_effort = effort
      if (caps.maxFiles) body.messages = messages.map(({ role, content }) => ({
        role, content: typeof content === 'string' ? content : content.map(part => part.type === 'file'
          ? { type: 'file', file: { filename: part.file.name, file_data: part.file.data } } : part),
      }))
      if (search) body.tools = [{ type: 'web_search', web_search: { enable: true, search_result: true } }]
      break
    case 'kimi':
      if (thinking !== 'auto' && /k2\.5/i.test(model)) body.thinking = { type: thinking }
      if (search) {
        if (/k2\.5/i.test(model)) {
          if (thinking === 'enabled') throw new RequestError('此 Kimi 模型的联网搜索与思考模式不能同时开启')
          body.thinking = { type: 'disabled' }
        }
        body.tools = [{ type: 'builtin_function', function: { name: '$web_search' } }]
      }
      break
    default:
      if (effort !== 'auto') body.reasoning_effort = effort
      if (thinking === 'disabled' && caps.family === 'openai') body.reasoning_effort = 'none'
  }
  return body
}

export function upstreamRequest(config, caps, messages, options) {
  const { baseUrl, apiKey, model } = config
  const { protocol, family } = caps
  const base = baseFor(baseUrl, family)
  const kind = protocol === 'messages' ? 'anthropic' : protocol === 'gemini' ? 'google' : 'bearer'
  const headers = {
    ...authHeaders(kind, apiKey, serviceFamily(new URL(baseUrl).hostname) === 'compatible'),
    'Content-Type': 'application/json', Accept: options.stream ? 'text/event-stream' : 'application/json',
  }
  switch (protocol) {
    case 'responses':
      return { url: `${base}/responses`, headers, body: responses(model, messages, caps, options) }
    case 'messages':
      return { url: `${base}/messages`, headers, body: claude(model, messages, caps, options) }
    case 'gemini': {
      const action = options.stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
      const id = encodeURIComponent(model.replace(/^(?:google\/)?models\//, ''))
      return { url: `${base}/models/${id}:${action}`, headers, body: gemini(model, messages, caps, options) }
    }
    case 'dashscope': {
      const multi = !!caps.maxImages || /omni/i.test(model)
      const endpoint = multi ? 'multimodal-generation' : 'text-generation'
      if (options.stream) headers['X-DashScope-SSE'] = 'enable'
      const input = { messages: multi ? messages.map(({ role, content }) => ({
        role, content: parts(content).map(part => part.type === 'text' ? { text: part.text } : { image: part.image_url.url }),
      })) : messages }
      const parameters = { result_format: 'message', ...qwenOptions(options) }
      if (options.stream) parameters.incremental_output = true
      return { url: `${base}/services/aigc/${endpoint}/generation`, headers, body: { model, input, parameters } }
    }
    default:
      return { url: `${base}/chat/completions`, headers, body: chat(model, messages, caps, options) }
  }
}
