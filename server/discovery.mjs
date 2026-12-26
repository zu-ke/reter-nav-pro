import { RequestError, aiBaseUrl } from './api.mjs'
import { authHeaders, baseFor, capabilities, serviceFamily, modelInfo } from './providers.mjs'

function describe(row, baseUrl, key) {
  const name = typeof row === 'string' ? row : row?.id ?? row?.name ?? row?.model
  if (typeof name !== 'string') return
  const id = name.trim().replace(/^models\//, '')
  if (!id || id.length > 120 || /[\s\\?#\x00-\x1f\x7f<>"`]/.test(id)
      || (key.length > 5 && id.includes(key)) || id === key || id.split('/').some(part => !part || /^\.\.?$/.test(part))) return
  const methods = row.supportedGenerationMethods
  if (Array.isArray(methods) && !methods.includes('generateContent') && !methods.includes('streamGenerateContent')) return
  if (/(?:embedding|rerank|moderation|whisper|dall-e|tts-|^tts$|audio-preview|realtime|gpt-image|^sora-|^veo-|^imagen-|transcribe|speech-to-text)/i.test(id)) return
  const inputs = row.architecture?.input_modalities ?? row.input_modalities
  const caps = row.capabilities
  const thinkingModes = Object.entries(caps?.thinking?.types || {})
    .filter(([, value]) => value === true || value?.supported === true).map(([type]) => type)
  const efforts = Object.entries(caps?.effort || {})
    .filter(([, value]) => value === true || value?.supported === true).map(([level]) => level)
  const info = modelInfo({
    vision: Array.isArray(inputs) ? inputs.includes('image')
      : caps?.vision?.supported ?? caps?.vision ?? caps?.image_input?.supported,
    context: row.inputTokenLimit ?? row.max_input_tokens ?? row.context_length,
    thinking: caps?.thinking?.supported ?? (typeof caps?.thinking === 'boolean' ? caps.thinking : undefined),
    ...(caps?.thinking?.types && { thinkingModes }),
    ...(caps?.effort && { efforts }),
    search: caps?.web_search?.supported ?? caps?.web_search,
  })
  return { id, info, capabilities: capabilities({ model: id, baseUrl, modelInfo: info }) }
}

export async function limitedJSON(response, limit = 4 * 1024 * 1024) {
  if (!response.body) throw new RequestError('上游返回了空内容', 502)
  const reader = response.body.getReader()
  const chunks = []
  let received = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      received += value.length
      if (received > limit) throw new RequestError('上游返回的数据过大', 502)
      chunks.push(value)
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw new RequestError('上游未返回有效的 JSON 数据，请检查基础 URL', 502) }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function discoveryError(status) {
  if (status === 401 || status === 403) return new RequestError('令牌无效或没有列出模型的权限', status)
  if (status === 429) return new RequestError('模型列表请求过于频繁，请稍后重试', 429)
  if (status === 404 || status === 405) return new RequestError('此地址未提供模型列表，请核对基础 URL', 502)
  return new RequestError('上游无法提供模型列表，请稍后重试', 502)
}

export async function discoverModels(input, previous, fetcher, signal) {
  const baseUrl = aiBaseUrl(input.baseUrl)
  const { hostname } = new URL(baseUrl)
  const home = serviceFamily(hostname)
  const family = home === 'compatible' && /\/v1beta$/.test(baseUrl) ? 'google' : home
  const apiKey = (typeof input.apiKey === 'string' ? input.apiKey.trim() : '')
    || (baseUrl === previous.baseUrl && previous.apiKey)
  if (!apiKey || !/^[\x21-\x7e]{1,500}$/.test(apiKey))
    throw new RequestError('请提供此地址的有效令牌')
  const headers = { ...authHeaders(family, apiKey, home === 'compatible'), Accept: 'application/json' }
  const url = new URL(`${baseFor(baseUrl, family, true)}/models`)
  const maas = hostname === 'maas.aliyuncs.com' || hostname.endsWith('.maas.aliyuncs.com')
  if (maas) {
    url.searchParams.set('page_no', '1')
    url.searchParams.set('page_size', '100')
  }
  const found = new Map()
  const pages = new Set()
  try {
    for (let page = 0; page < 20; page++) {
      const response = await fetcher(url.href, { method: 'GET', headers, signal, redirect: 'error' })
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        throw discoveryError(response.status)
      }
      const body = await limitedJSON(response)
      if (body?.error || body?.base_resp?.status_code) throw discoveryError(body?.error?.code)
      const page = body?.output && typeof body.output === 'object' ? body.output : body
      const rows = Array.isArray(body) ? body : Array.isArray(page?.models) ? page.models
        : body?.data?.models ?? body?.data ?? body?.models
      if (!Array.isArray(rows)) throw new RequestError('无法识别服务商的模型列表，请检查基础 URL', 502)
      for (const row of rows) {
        const item = describe(row, baseUrl, apiKey)
        if (item && !found.has(item.id)) found.set(item.id, item)
        if (found.size > 5000) throw new RequestError('模型列表过大，请缩小上游令牌的授权范围', 502)
      }
      const next = body.nextPageToken || (body.has_more && body.last_id) ||
        (maas && Number(page.total) > Number(page.page_no ?? 1) * Number(page.page_size || rows.length || 1)
          ? Number(page.page_no ?? 1) : null)
      if (!next) break
      if (typeof next !== 'string' && !Number.isSafeInteger(next) ||
        typeof next === 'string' && next.length > 2048 || pages.has(String(next)) || page === 19)
        throw new RequestError('模型列表分页异常，请重试', 502)
      pages.add(String(next))
      if (body.nextPageToken) url.searchParams.set('pageToken', String(next))
      else if (body.has_more && body.last_id) url.searchParams.set('after_id', String(next))
      else url.searchParams.set('page_no', String(Number(next) + 1))
    }
  } catch (error) {
    if (signal.aborted) throw new RequestError('获取模型列表超时，请重试', 504)
    if (error instanceof RequestError) throw error
    throw new RequestError('连接失败，请检查基础 URL 和网络', 502)
  }
  if (!found.size) throw new RequestError('没有可用的对话模型，请检查令牌权限', 422)
  return { models: [...found.values()] }
}
