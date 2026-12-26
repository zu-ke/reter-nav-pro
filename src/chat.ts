import { ApiError } from './model'
import { readImage } from './brand'

export type ChatOptions = {
  stream: boolean
  search: boolean
  catalog: boolean
  thinking: 'auto' | 'enabled' | 'disabled' | 'adaptive'
  effort: string
}
export type Capabilities = {
  family: string
  protocol: string
  provider: string
  search: boolean
  thinking: ChatOptions['thinking'][]
  efforts: string[]
  maxImages: number | null
  imageBytes: number
  maxBytes: number
  imageSide: number
  imageTypes: string[]
  fileTypes: Record<string, string>
  fileBytes: number
  maxFiles: number | null
  streamOnly: boolean
  pdfPages: number
  textBytes: number
}
export type ModelInfo = {
  vision?: boolean
  thinking?: boolean
  search?: boolean
  context?: number
  thinkingModes?: Array<'adaptive' | 'between_tools' | 'disabled' | 'enabled'>
  efforts?: Array<'low' | 'medium' | 'high' | 'xhigh' | 'max'>
}
export type AIModel = { id: string; info: ModelInfo; capabilities: Capabilities }
export type Status = {
  ready: boolean
  model: string | null
  reason: string | null
  capabilities?: Capabilities
  revision: string
  version: string
  options: ChatOptions
}
export type Attachment = { name: string; url: string; size: number; kind: 'image' | 'document' | 'text' }
export type Question = { text: string; files: Attachment[] }
export type Source = { title: string; url: string }
export type Turn = Question & {
  id: number
  model: string
  revision: string
  options: ChatOptions
  answer: string
  thinking: string
  sources: Source[]
  state: 'pending' | 'done' | 'stopped' | 'error'
  failure?: string
}
export const initialOptions: ChatOptions = { stream: true, search: false, thinking: 'auto', effort: 'auto', catalog: false }
export async function checked(response: Response) {
  if (!response.ok) {
    const issue = await response.json().catch(() => ({}))
    throw new ApiError(issue.error || '请求失败，请稍后重试', response.status)
  }
  return response
}
export async function chatApi<T>(name: string, method = 'GET', data?: object, signal?: AbortSignal): Promise<T> {
  const response = await checked(await fetch(`/api/ai/${name}`, {
    method, signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data),
  }))
  return response.json()
}
export function explain(cause: unknown) {
  if (cause instanceof ApiError) return `${cause.message}（${cause.status}）`
  return '无法连接本地服务，请稍后重试'
}
export const textExtensions = '.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.log,.ini,.toml,.js,.mjs,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.c,.cpp,.h,.cs,.php,.sql,.html,.css,.sh,.vue,.swift,.kt,.tex'
export function fileTypes(caps: Capabilities) {
  return [textExtensions, ...(caps.maxImages === 0 ? [] : caps.imageTypes), ...Object.keys(caps.fileTypes).map(ext => `.${ext}`)].join(',')
}
export const mb = (bytes: number) => `${+(bytes / 1048576).toFixed(1)} MiB`
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  return bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KiB` : mb(bytes)
}
function fileKind(file: File): Attachment['kind'] {
  if (file.type.startsWith('image/')) return 'image'
  if (/\.(?:pdf|docx|xlsx|pptx)$/i.test(file.name) || file.type === 'application/pdf') return 'document'
  return 'text'
}
export function checkAttachments(files: Pick<Attachment, 'size' | 'kind' | 'name'>[], caps: Capabilities) {
  let text = 0, docs = 0, count = 0, images = 0, encoded = 0
  for (const { kind, size, name } of files) {
    if (!size) throw new Error('不能添加空文件')
    if (kind === 'image') {
      if (caps.maxImages === 0) throw new Error('此模型不支持图片输入')
      images++
      if (caps.maxImages !== null && images > caps.maxImages) throw new Error(`一次最多添加 ${caps.maxImages} 张图片`)
      if (size > caps.imageBytes) throw new Error(`单张图片不能超过 ${mb(caps.imageBytes)}`)
    }
    if (kind === 'document') {
      const ext = name.split('.').at(-1)!.toLowerCase()
      if (!Object.hasOwn(caps.fileTypes, ext)) throw new Error('此模型不支持该文档类型，可改用文本文件')
      if (caps.maxFiles !== null && ++count > caps.maxFiles) throw new Error(`一次最多添加 ${caps.maxFiles} 个文档`)
      docs += size
      if (size > caps.fileBytes) throw new Error(`单个文档不能超过 ${mb(caps.fileBytes)}`)
      if (caps.family === 'openai' && docs > caps.fileBytes) throw new Error(`文档合计不能超过 ${mb(caps.fileBytes)}`)
    }
    if (kind === 'text') {
      text += size
      if (text > caps.textBytes) throw new Error(`文本文件合计不能超过 ${mb(caps.textBytes)}`)
    }
    encoded += Math.ceil(size / 3) * 4
  }
  if (encoded >= caps.maxBytes) throw new Error(`编码后的请求不能超过 ${mb(caps.maxBytes)}，请减少附件`)
}
export async function readAttachments(files: File[], current: Attachment[], caps: Capabilities) {
  const pending = files.map(file => ({ file, name: file.name, kind: fileKind(file), size: file.size }))
  checkAttachments([...current, ...pending], caps)
  const result: Attachment[] = []
  // Decode in sequence to avoid simultaneous bitmap allocations on mobile.
  for (const { file, kind, size } of pending) {
    const name = file.name
    if (!name.trim() || name.length > 200 || /[\\/]/.test(name)) throw new Error('请缩短或更换附件名称')
    let url: string
    if (kind === 'image') {
      if (!caps.imageTypes.includes(file.type))
        throw new Error(`请选择 ${caps.imageTypes.map(mime => mime.slice(6).toUpperCase()).join('、')} 图片`)
      url = await readImage(file, caps.imageBytes / 1024, caps.imageSide)
    } else {
      let mime = 'text/plain'
      if (kind === 'document') {
        const ext = name.split('.').at(-1)!.toLowerCase()
        mime = caps.fileTypes[ext]
        if (ext === 'pdf') {
          if ((await file.slice(0, 5).text()) !== '%PDF-' || !(await file.slice(-1024).text()).includes('%%EOF'))
            throw new Error(`${name} 不是有效的 PDF`)
        } else if ((await file.slice(0, 4).text()) !== 'PK\x03\x04' || !(await file.slice(-65557).text()).includes('PK\x05\x06')) {
          throw new Error(`${name} 不是有效的 Office 文档或已加密`)
        }
      } else {
        if (!textExtensions.split(',').some(ext => name.toLowerCase().endsWith(ext)))
          throw new Error('请使用文本、Markdown、CSV、JSON 或源代码文件')
        let value
        try { value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
        catch { throw new Error('文本文件请使用 UTF-8 编码') }
        if (!value.trim() || value.includes('\0')) throw new Error(`${name} 不是有效的文本文件`)
      }
      url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error(`无法读取 ${name}`))
        reader.readAsDataURL(file.slice(0, size, mime))
      })
    }
    result.push({ kind, size, url, name })
  }
  return result
}

export function messagesFor(previous: Turn[], question: Question) {
  const history: { role: string; content: string }[] = []
  let remaining = 12000 - question.text.length
  for (let i = previous.length - 1; i >= 0 && history.length < 14; i--) {
    const turn = previous[i]
    if (turn.state !== 'done' || !turn.answer.trim()) continue
    const text = turn.text || '（附件提问，附件未再次发送）'
    const answer = turn.answer.length <= 4000 ? turn.answer : `${turn.answer.slice(0, 3999).replace(/[\ud800-\udbff]$/, '')}…`
    remaining -= text.length + answer.length
    if (remaining < 0) break
    history.unshift({ role: 'user', content: text }, { role: 'assistant', content: answer })
  }
  const content = question.files.length ? [
    ...(question.text ? [{ type: 'text', text: question.text }] : []),
    ...question.files.map(({ kind, name, url }) => kind === 'image'
      ? { type: 'image_url', image_url: { url } } : { type: 'file', file: { name, data: url } }),
  ] : question.text
  return [...history, { role: 'user', content }]
}

type Part = { text?: string; thinking?: string; sources?: Source[]; error?: string; status?: number; done?: boolean }
export async function readReply(response: Response, onPart: (part: Part) => void) {
  await checked(response)
  let completed = false, emitted = false
  function consume(part: Part) {
    if (part.error) throw new ApiError(part.error, part.status || 502)
    if (typeof part.text === 'string' && part.text) emitted = true
    if (part.text || part.thinking || part.sources) onPart(part)
    if (part.done === true) completed = true
  }
  if (response.headers.get('content-type')?.includes('application/json')) consume(await response.json())
  else {
    if (!response.body) throw new ApiError('未收到回复数据', 502)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (!completed) {
        const { done, value } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        const lines = buffer.split(/\r?\n/)
        buffer = done ? '' : lines.pop() || ''
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          let part
          try { part = JSON.parse(line.slice(5)) } catch { throw new ApiError('回复格式异常，请重试', 502) }
          consume(part)
        }
        if (done) break
      }
    } finally { void reader.cancel().catch(() => {}) }
  }
  if (!completed || !emitted) throw new ApiError('回复意外中断，请重试', 502)
}
