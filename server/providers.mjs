// Values are for inline inputs. File-storage and remote-URL limits are different.
const MiB = 1024 * 1024
export const maxChatBytes = 128 * MiB
// The wire ceilings for these models include the Base64 expansion.
const inlineLimit = megabytes => Math.floor((megabytes * MiB - 24) / 4) * 3
const officeTypes = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const labels = {
  openai: 'OpenAI', anthropic: 'Claude', google: 'Gemini', deepseek: 'DeepSeek',
  minimax: 'MiniMax', qwen: '通义千问', kimi: 'Kimi', glm: 'GLM', compatible: 'OpenAI 兼容服务',
}
const matches = (host, domain) => host === domain || host.endsWith('.' + domain)

export function serviceFamily(host) {
  if (matches(host, 'anthropic.com')) return 'anthropic'
  if (host === 'generativelanguage.googleapis.com') return 'google'
  if (matches(host, 'deepseek.com')) return 'deepseek'
  if (matches(host, 'minimax.io') || matches(host, 'minimaxi.com') || matches(host, 'minimax.chat')) return 'minimax'
  if (matches(host, 'maas.aliyuncs.com') || matches(host, 'dashscope.aliyuncs.com')) return 'qwen'
  if (matches(host, 'moonshot.cn') || matches(host, 'moonshot.ai') || matches(host, 'kimi.com') || matches(host, 'kimi.ai')) return 'kimi'
  if (matches(host, 'bigmodel.cn') || matches(host, 'z.ai')) return 'glm'
  if (matches(host, 'openai.com')) return 'openai'
  return 'compatible'
}

// Gateways frequently qualify the model with an organization name or region.
function identify(name) {
  if (/(?:^|[/:._-])claude(?:[.-]|$)/.test(name)) return 'anthropic'
  if (/(?:^|[/:._-])gemini(?:[.-]|$)/.test(name)) return 'google'
  if (/(?:^|[/:._-])deepseek/.test(name)) return 'deepseek'
  if (/(?:^|[/:._-])minimax/.test(name)) return 'minimax'
  if (/(?:^|[/:._-])(?:qwen|qwq)/.test(name)) return 'qwen'
  if (/(?:^|[/:._-])(?:moonshot|kimi)/.test(name)) return 'kimi'
  if (/(?:^|[/:._-])(?:chat)?glm/.test(name)) return 'glm'
  if (/(?:^|[/:._-])(?:chatgpt|gpt(?!-oss)|o[134](?:-|$))/.test(name)) return 'openai'
  return 'compatible'
}

export function baseFor(baseUrl, family, discovery = false) {
  const { origin, pathname, hostname } = new URL(baseUrl)
  const path = pathname.replace(/\/+$/, '')
  const home = serviceFamily(hostname)
  if (home === 'qwen' && (!path || path === '/api/v1')) {
    return origin + (matches(hostname, 'maas.aliyuncs.com') ? '/api/v1' : discovery ? '/compatible-mode/v1' : '/api/v1')
  }
  if (home === 'glm' && !path) return origin + '/api/paas/v4'
  if (family === 'google') {
    if (!path) return origin + '/v1beta'
    if (home !== 'google' && /\/v1$/.test(path)) return origin + path.slice(0, -3) + '/v1beta'
  }
  if (!path && home === 'deepseek') return origin
  return origin + (path || '/v1')
}

export function authHeaders(kind, token, gateway = false) {
  if (kind === 'anthropic') return {
    'x-api-key': token, 'anthropic-version': '2023-06-01',
    ...(gateway ? { Authorization: `Bearer ${token}` } : {}),
  }
  if (kind === 'google') return { 'x-goog-api-key': token, ...(gateway ? { Authorization: `Bearer ${token}` } : {}) }
  return { Authorization: `Bearer ${token}` }
}

export function capabilities({ model = '', baseUrl, vision, modelInfo, protocol: savedProtocol }) {
  const { hostname, pathname } = new URL(baseUrl)
  const home = serviceFamily(hostname)
  const name = model.toLowerCase()
  const family = identify(name)
  const provider = labels[family !== 'compatible' ? family : home]
  let protocol = 'chat'
  let search = false
  let thinking = []
  let efforts = []
  let maxImages = 0
  let imageMB = 0
  let payloadMB = 32
  let pdfMB = 0
  let pdfPages = 0
  let maxFiles = null
  let office = false
  let imageSide = 0
  let imageTypes = ['image/png', 'image/jpeg', 'image/webp']
  let imageEncodedMB = 0
  let streamOnly = false
  const levels = ['low', 'medium', 'high']
  if (family === 'openai') {
    const old = /gpt-3|gpt-4(?:-turbo)?$|o1-mini|o3-mini/.test(name)
    protocol = /gpt-3|chatgpt-4o|gpt-4(?:-turbo)?$/.test(name) ? 'chat' : 'responses'
    search = protocol === 'responses' && !/gpt-4\.1-nano|gpt-5-nano|o1|o3-mini/.test(name)
    if (/gpt-[5-9]|(?:^|[/:])o[134]/.test(name) && !/chat-latest/.test(name)) {
      const modern = /gpt-(5\.[1-9]|[6-9])/.test(name)
      thinking = modern && !/pro|codex/.test(name) ? ['enabled', 'disabled'] : ['enabled']
      efforts = /gpt-5-pro/.test(name) ? ['high'] : /gpt-5\.\d+-pro/.test(name) ? ['medium', 'high', 'xhigh']
        : /gpt-(5\.[2-9]|[6-9])/.test(name) ? [...levels, 'xhigh'] : /gpt-5(?!\.)/.test(name) ? ['minimal', ...levels] : levels
    }
    if (!old || /gpt-4-turbo/.test(name)) {
      maxImages = 1500
      payloadMB = 512
      imageMB = 512
      if (protocol === 'responses') { pdfMB = 50; office = true }
    }
  } else if (family === 'anthropic') {
    protocol = 'messages'
    search = !/claude-(?:2|instant|3-(?:haiku|opus))/.test(name)
    const adaptive = /(?:opus|sonnet)[-.]4[-.][6-9]|claude-(?:fable|mythos)|claude-(?:opus|sonnet|haiku)-[5-9]/.test(name)
    if (adaptive) {
      const id = name.replace(/\./g, '-')
      const required = /opus-4-[7-9]|(?:opus|sonnet|haiku)-5-[5-9]|(?:opus|sonnet|haiku)-6|fable|mythos/.test(id)
      const sonnet55 = /claude-sonnet-5[-.]5/.test(name)
      const haiku55 = /claude-haiku-5[-.]5/.test(name)
      const alwaysAdaptive = /claude-opus-5-5|claude-fable-5(?:-[1-9])?|claude-mythos-5(?:-[1-9])?|claude-(?:opus|sonnet|haiku)-[6-9]/.test(id)
        || /claude-(?:fable|mythos)-[6-9]/.test(id)
      thinking = sonnet55 ? ['adaptive', 'between_tools'] : haiku55 ? ['adaptive', 'disabled']
        : alwaysAdaptive ? ['adaptive']
          : /claude-(?:opus|sonnet)-5(?:-|$)/.test(id) ? ['adaptive', 'disabled']
            : /claude-opus-4-[7-9]/.test(id) ? ['adaptive', 'disabled']
              : ['adaptive', 'enabled', 'disabled']
      const fullEffort = /claude-(?:opus|sonnet|haiku)-5-[5-9]|claude-opus-5(?:-|$)/.test(id)
      efforts = fullEffort ? [...levels, 'xhigh', 'max']
        : /opus|fable|mythos/.test(name) ? [...levels, ...(required ? ['xhigh'] : []), 'max'] : levels
    } else if (/3[-.]7|(?:opus|sonnet|haiku)-4|claude-4/.test(name)) {
      thinking = ['enabled', 'disabled']
      efforts = levels
    }
    const largeContext = modelInfo?.context ? modelInfo.context >= 1000000
      : /(?:opus|sonnet)-4[-.][6-9]|(?:opus|sonnet)-[5-9]|fable|mythos/.test(name)
    maxImages = largeContext ? 600 : 100
    imageEncodedMB = 10
    payloadMB = 32
    pdfMB = 32
    pdfPages = largeContext ? 600 : 100
    imageSide = 8000
  } else if (family === 'google') {
    protocol = 'gemini'
    search = !/gemini-1|embedding|image-generation/.test(name)
    if (/gemini-[3-9]/.test(name)) {
      thinking = ['enabled']
      efforts = /3\.1-flash-lite/.test(name) ? [...levels, 'minimal']
        : /flash/.test(name) ? ['minimal', ...levels] : /3\.0-|3-pro/.test(name) ? ['low', 'high'] : levels
    } else if (/2\.5/.test(name)) {
      thinking = /pro/.test(name) ? ['enabled'] : ['enabled', 'disabled']
      efforts = levels
    }
    maxImages = 3600
    imageMB = 20
    payloadMB = 20
    pdfMB = 20
    pdfPages = 1000
  } else if (family === 'deepseek') {
    const flash = /deepseek-(?:flash|v4\.1-flash|v4-flash-vision)/.test(name)
    if (!/reasoner|(?:^|-)r1/.test(name)) thinking = ['enabled', 'disabled']
    else thinking = ['enabled']
    if (/deepseek-(flash|pro|v4)/.test(name)) efforts = ['low', 'high', 'max']
    search = flash
    if (flash || /-vl/.test(name)) {
      maxImages = 600
      imageMB = 32
      payloadMB = 48
      imageSide = 8192
    }
  } else if (family === 'minimax') {
    if (/minimax-m[3-9]/.test(name)) {
      maxImages = 200
      imageMB = 10
      payloadMB = 128
      const fixed = /minimax-m(?:[4-9]|3\.[1-9])/.test(name)
      thinking = fixed ? ['adaptive'] : ['adaptive', 'disabled']
      if (fixed) efforts = [...levels, 'xhigh', 'max']
    } else if (/-m2/.test(name)) thinking = ['enabled']
  } else if (family === 'qwen') {
    if (matches(hostname, 'dashscope.aliyuncs.com') && /^\/(?:api\/v1\/?)?$/.test(pathname)) protocol = 'dashscope'
    search = !/embed|rerank|qwq|coder|omni|(?:^|-)mt-/.test(name)
    if (/qwen[34]|qwen-(?:plus|turbo|max)|qwq/.test(name) && !/coder|instruct|non-thinking/.test(name)) {
      thinking = /thinking|qwq/.test(name) ? ['enabled'] : ['enabled', 'disabled']
      efforts = levels
    }
    streamOnly = /qwen3\.5-(?:122b-a10b|27b)|qwq|omni/.test(name)
    if (/vl|omni|qwen3\.[5-9]|qwen4/.test(name)) {
      maxImages = 250
      imageEncodedMB = /qwen3|qwen4/.test(name) ? 50 : 10
      payloadMB = 100
    }
  } else if (family === 'kimi') {
    if (/k3/.test(name)) {
      protocol = 'responses'
      thinking = ['enabled']
      efforts = ['low', 'high', 'max']
    } else if (/k2\.5/.test(name)) thinking = ['enabled', 'disabled']
    else if (/thinking/.test(name)) thinking = ['enabled']
    search = !/thinking/.test(name)
    if (/vision|k2\.5|k3/.test(name)) {
      maxImages = null // Kimi caps the body, not the number of images.
      imageMB = 100
      payloadMB = 100
    }
  } else if (family === 'glm') {
    search = !/embedding|rerank|ocr/.test(name)
    if (/4[.-][5-9]|glm-?[5-9]|glm-z1/.test(name))
      thinking = /glm-?5\.[3-9]/.test(name) ? ['enabled'] : ['enabled', 'disabled']
    if (/glm-?5\.[2-9]/.test(name)) efforts = /5\.2/.test(name) ? ['high', 'max'] : ['low', 'high', 'max']
    if (/glm-?4(?:\.\d)?-?v|glm-?[5-9](?:\.\d)?-?v|glm-?5\.3-flash/.test(name)) {
      maxImages = /glm-?4v-flash/.test(name) ? 0 : /glm-?4v-plus/.test(name) ? 5
        : matches(hostname, 'z.ai') && /glm-?5v/.test(name) ? 150 : 50
      imageMB = 5
      imageTypes = ['image/jpeg', 'image/png']
      imageSide = 6000
    }
    if (matches(hostname, 'bigmodel.cn') && /glm-?(?:5|4\.[567])/.test(name)) {
      office = true
      pdfMB = 50
      maxFiles = 50
      payloadMB = 128
    }
  } else if (vision || modelInfo?.vision) {
    maxImages = modelInfo?.vision ? null : 2
    imageMB = modelInfo?.vision ? 20 : 2
  }
  if (modelInfo?.vision === false) maxImages = 0
  if (savedProtocol && ['responses', 'chat', 'messages', 'gemini', 'dashscope'].includes(savedProtocol))
    protocol = savedProtocol
  if (Array.isArray(modelInfo?.thinkingModes)) thinking = modelInfo.thinkingModes
  if (Array.isArray(modelInfo?.efforts)) efforts = modelInfo.efforts
  if (modelInfo?.vision === true && !imageMB && !imageEncodedMB) { maxImages = null; imageMB = 20 }
  if (modelInfo?.search === false) search = false
  if (modelInfo?.thinking === false) { thinking = []; efforts = [] }
  const maxBytes = Math.min(maxChatBytes, payloadMB * MiB)
  const fileTypes = { ...(pdfMB ? { pdf: 'application/pdf' } : {}), ...(office ? officeTypes : {}) }
  return {
    family, provider, protocol, search, thinking, efforts, maxImages,
    imageBytes: Math.min(imageEncodedMB ? inlineLimit(imageEncodedMB) : imageMB * MiB, inlineLimit(payloadMB), inlineLimit(128)),
    imageTypes, imageSide, maxBytes, maxFiles, fileTypes, streamOnly,
    fileBytes: Math.min(pdfMB * MiB, inlineLimit(payloadMB)), pdfPages, textBytes: MiB,
  }
}

export const defaults = { stream: true, search: false, thinking: 'auto', effort: 'auto', catalog: false }
export function validOptions(options, caps) {
  return !!options && typeof options === 'object' && !Array.isArray(options)
    && Object.keys(options).every(key => Object.hasOwn(defaults, key))
    && ['stream', 'search', 'catalog'].every(key => typeof options[key] === 'boolean')
    && (options.stream || !caps.streamOnly)
    && (!options.search || caps.search)
    && !(options.search && caps.family === 'openai' && options.effort === 'minimal')
    && !(options.search && caps.family === 'kimi' && caps.protocol === 'chat' && options.thinking === 'enabled')
    && !(caps.family === 'anthropic' && ['enabled', 'between_tools', 'disabled'].includes(options.thinking)
      && ['max', 'xhigh'].includes(options.effort))
    && (options.thinking === 'auto' || caps.thinking.includes(options.thinking))
    && (options.effort === 'auto' || (options.thinking !== 'disabled' && caps.efforts.includes(options.effort)))
}

// Accept only a few inert capability hints. Do not trust arbitrary upstream URLs,
// header names, descriptions, next links, tool definitions or credential fields.
export function modelInfo(value) {
  const result = {}
  for (const field of ['vision', 'thinking', 'search']) {
    if (typeof value?.[field] === 'boolean') result[field] = value[field]
  }
  const knownThinking = ['adaptive', 'between_tools', 'disabled', 'enabled']
  if (Array.isArray(value?.thinkingModes))
    result.thinkingModes = [...new Set(value.thinkingModes.filter(item => knownThinking.includes(item)))].slice(0, knownThinking.length)
  const knownEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
  if (Array.isArray(value?.efforts))
    result.efforts = [...new Set(value.efforts.filter(item => knownEfforts.includes(item)))].slice(0, knownEfforts.length)
  if (Number.isSafeInteger(value?.context) && value.context > 0 && value.context <= 100_000_000)
    result.context = value.context
  return result
}
