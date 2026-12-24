import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowDown, ArrowUp, ArrowUpRight, Check, CircleHelp, Copy, ImagePlus, LoaderCircle,
  PencilLine, RotateCcw, Settings2, Sparkles, Square, Trash2, X,
} from 'lucide-react'
import { Modal } from './ui'
import { ApiError, useApp } from './model'
import { imageTypes, readImage } from './brand'

type Status = { ready: boolean; provider: string; model: string | null; reason: string | null; vision?: boolean }
type Attachment = { name: string; url: string }
type Question = { text: string; images: Attachment[] }
type Turn = Question & {
  id: number
  answer: string
  state: 'pending' | 'done' | 'stopped' | 'error'
  failure?: string
}
const prompts = ['帮我找一个适合做笔记的工具', '比较常用的 AI 助手', '整理一套前端开发工具清单']
const statusLabels: Record<string, string> = {
  'missing-key': '尚未配置 AI 密钥', 'missing-model': '尚未配置模型', 'invalid-endpoint': '服务地址配置有误',
  session: '登录已过期，请刷新并重新登录', offline: '无法读取配置，请重试',
}
const failures: Record<number, string> = {
  401: '鉴权失败', 429: '请求受限', 503: '服务未配置', 502: '服务商响应异常', 504: '请求超时', 413: '内容过大',
}

function failureMessage(cause: unknown) {
  if (!(cause instanceof ApiError)) return '连接中断，请检查网络后重试。'
  const label = failures[cause.status] || '请求失败'
  return `${label}（${cause.status}）${cause.message}`
}

// Keep the transcript intact. Only completed pairs fit into the next textual context.
function messagesFor(previous: Turn[], question: Question) {
  const history: { role: string; content: string }[] = []
  let remaining = 12_000 - question.text.length
  for (let i = previous.length - 1; i >= 0 && history.length < 14; i--) {
    const turn = previous[i]
    if (turn.state !== 'done' || !turn.answer.trim()) continue
    const text = turn.text || '（图片提问，图片未再次发送）'
    const answer = turn.answer.length <= 4000 ? turn.answer : `${turn.answer.slice(0, 3999).replace(/[\ud800-\udbff]$/, '')}…`
    remaining -= text.length + answer.length
    if (remaining < 0) break
    history.unshift({ role: 'user', content: text }, { role: 'assistant', content: answer })
  }
  const { text, images } = question
  const content = images.length ? [
    ...(text ? [{ type: 'text', text }] : []),
    ...images.map(({ url }) => ({ type: 'image_url', image_url: { url } })),
  ] : text
  return [...history, { role: 'user', content }]
}

async function readEvents(response: Response, onText: (text: string) => void) {
  if (!response.body) throw new ApiError('未收到回复数据', 502)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let completed = false
  let emitted = false
  function consume(event: string) {
    for (const line of event.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const raw = line.slice(5).trim()
      if (!raw) continue
      let data
      try { data = JSON.parse(raw) } catch { throw new ApiError('回复格式异常，请重试', 502) }
      if (data.error) throw new ApiError(data.error, data.status || 502)
      if (typeof data.text === 'string' && data.text) {
        emitted = true
        onText(data.text)
      }
      if (data.done === true) completed = true
    }
  }
  try {
    while (!completed) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() || ''
      for (const event of events) consume(event)
    }
    buffer += decoder.decode()
    if (buffer.trim()) consume(buffer)
    if (!completed || !emitted) throw new ApiError('回复意外中断，请重试', 502)
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function CopyAnswer({ answer }: { answer: string }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2000)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(answer)
      setFeedback('已复制')
    } catch { setFeedback('请选中文字手动复制') }
  }
  return <button type="button" className="ai-action" onClick={() => void copy()}>
    {feedback === '已复制' ? <Check size={14} /> : <Copy size={14} />}{feedback || '复制回答'}
  </button>
}

export function Assistant() {
  const { data, isAdmin, dismiss } = useApp()
  const [status, setStatus] = useState<Status | null>(null)
  const [refresh, refreshStatus] = useState(0)
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const [settings, setSettings] = useState(false)
  const [includeCatalog, setIncludeCatalog] = useState(true)
  const [error, setError] = useState('')
  const [showLatest, setShowLatest] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const help = useRef<HTMLElement>(null)
  const follow = useRef(true)
  const sequence = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const pending = turns.at(-1)?.state === 'pending'
  const hasTurns = turns.length > 0
  const vision = status?.ready && status.vision === true
  const catalog = useMemo(() => {
    const lines: string[] = []
    let size = 0
    for (const site of data.links.slice(0, 80)) {
      const line = `${site.name}｜${site.url.split(/[?#]/)[0]}｜${site.description}`
      size += line.length + 1
      if (size > 5000) break
      lines.push(line)
    }
    return lines
  }, [data.links])
  const service = !status ? '正在检查配置…' : status.ready ? `${status.provider} · ${status.model}`
    : statusLabels[status.reason || ''] || '请先配置 AI 服务'
  const capability = vision ? '可选择或粘贴 PNG、JPEG、WebP，每次最多 2 张，每张 2 MiB' : '仅支持文字。请先在 AI 服务中确认模型支持图片输入。'
  const configure = isAdmin && <a className="ai-action" href="#/manage/ai" onClick={dismiss}><Settings2 size={15} />配置 AI 服务</a>
  const focusInput = () => input.current?.focus({ preventScroll: true })

  useEffect(() => {
    const check = new AbortController()
    setStatus(null)
    fetch('/api/ai/status', { signal: check.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new ApiError('读取状态失败', response.status)
        const next: Status = await response.json()
        if (!check.signal.aborted) setStatus(next)
      })
      .catch((cause) => {
        if (!check.signal.aborted) setStatus({ ready: false, provider: '', model: null,
          reason: cause instanceof ApiError && cause.status === 401 ? 'session' : 'offline' })
      })
    return () => check.abort()
  }, [refresh, data.configRevisions?.ai, data.aiConfig?.model, data.aiConfig?.baseUrl, data.aiConfig?.vision, data.aiConfig?.hasKey])
  useEffect(() => () => {
    controller.current?.abort()
    controller.current = null
  }, [])
  useLayoutEffect(() => {
    if (settings) help.current?.focus({ preventScroll: true })
  }, [settings])
  useLayoutEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    input.current.style.height = `${input.current.scrollHeight}px`
  }, [draft])
  useLayoutEffect(() => {
    if (!settings && follow.current && log.current && turns.length) log.current.scrollTop = log.current.scrollHeight
  }, [turns, settings, images, error, draft])
  useLayoutEffect(() => {
    const viewport = log.current
    if (!viewport || settings || !hasTurns) return
    let { clientWidth: width, clientHeight: height } = viewport
    const extent = () => viewport.scrollHeight - viewport.clientHeight
    let progress = viewport.scrollTop / Math.max(1, extent())
    function onScroll() {
      // A rotation can clamp scrollTop and fire scroll before ResizeObserver runs.
      if (!viewport || viewport.clientWidth !== width || viewport.clientHeight !== height) return
      const max = extent()
      progress = viewport.scrollTop / Math.max(1, max)
      follow.current = max - viewport.scrollTop < 48
      setShowLatest(!follow.current)
    }
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight) return
      const reflow = viewport.clientWidth !== width
      width = viewport.clientWidth
      height = viewport.clientHeight
      if (follow.current) viewport.scrollTop = viewport.scrollHeight
      else if (reflow) viewport.scrollTop = progress * extent()
      onScroll()
    })
    viewport.addEventListener('scroll', onScroll)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', onScroll)
    }
  }, [settings, hasTurns])

  function closeHelp() {
    setSettings(false)
    focusInput()
  }
  function jumpToLatest() {
    follow.current = true
    setShowLatest(false)
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }
  function clear() {
    setTurns([])
    setImages([])
    setError('')
    setDraft('')
    setSettings(false)
    jumpToLatest()
    focusInput()
  }
  async function attach(files: File[]) {
    if (!files.length || reading) return
    if (!vision) return setError(capability)
    if (images.length + files.length > 2) return setError('每次最多添加 2 张图片，请先移除一张。')
    setReading(true)
    setError('')
    try {
      const next = await Promise.all(files.map(async file => ({ name: file.name, url: await readImage(file, 2048) })))
      setImages(current => [...current, ...next])
      setSettings(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取图片')
    } finally {
      setReading(false)
      focusInput()
    }
  }

  async function submit(retry?: Turn) {
    if (controller.current || reading || !status) return
    const question = retry ? { text: retry.text, images: retry.images } : { text: draft.trim(), images }
    if (!question.text && !question.images.length) return
    if (!status.ready) {
      setSettings(true)
      return
    }
    if (question.images.length && !vision) return setError(capability)
    setError('')
    setSettings(false)
    if (!retry) {
      setDraft('')
      setImages([])
    }
    const previous = retry ? turns.slice(0, -1) : turns
    const turn: Turn = { ...question, id: ++sequence.current, answer: '', state: 'pending' }
    // Bound in-memory previews independently of the smaller context sent to the provider.
    const visible = previous.slice(-15)
    setTurns([...visible, turn])
    jumpToLatest()
    focusInput()
    const abort = new AbortController()
    controller.current = abort
    let answer = ''
    function update(changes: Partial<Turn>) {
      if (controller.current === abort) setTurns([...visible, { ...turn, answer, ...changes }])
    }
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ messages: messagesFor(previous, question), context: includeCatalog ? catalog.join('\n') : '' }),
        signal: abort.signal,
      })
      if (!response.ok) {
        const result = await response.json().catch(() => ({}))
        throw new ApiError(result.error || '请稍后重试', response.status)
      }
      await readEvents(response, (text) => {
        answer += text
        update({})
      })
      update({ state: 'done' })
    } catch (cause) {
      if (abort.signal.aborted) update({ state: 'stopped' })
      else update({ state: 'error', failure: failureMessage(cause) })
    } finally {
      if (controller.current === abort) controller.current = null
      if (abort.signal.aborted || document.activeElement === document.body) focusInput()
    }
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      void submit()
    }
  }
  function edit(turn: Turn) {
    if (draft || images.length) return setError('请先处理输入框中的草稿，再编辑上次问题。')
    setDraft(turn.text)
    setImages(turn.images)
    setTurns(turns.slice(0, -1))
    setError('')
    focusInput()
  }
  const tools = <div className="assistant-tools">
    <button type="button" className="assistant-tool" aria-label="AI 使用说明" title="AI 使用说明" aria-expanded={settings}
      aria-controls={settings ? 'assistant-help' : undefined}
      onClick={() => settings ? closeHelp() : setSettings(true)}><CircleHelp size={18} /></button>
    {(turns.length > 0 || images.length > 0 || !!draft) && <button type="button" className="assistant-tool" title="清空对话" aria-label="清空对话"
      disabled={pending || reading} onClick={clear}><Trash2 size={17} /></button>}
  </div>
  const identity = <span className="assistant-identity" role="status">
    {status?.ready && <span className="ai-ready">已配置 · {vision ? '图文' : '仅文字'}</span>}
    <span className="ai-model" title={service}>{service}</span>
  </span>
  return (
    <Modal title="AI 工作助手" description={identity} toolbar={tools} wide className="ai-dialog"
      onEscape={settings ? closeHelp : undefined}>
      <div className="assistant-layout">
        {settings && <section ref={help} id="assistant-help" className="ai-config" aria-label="AI 服务配置说明" tabIndex={0}>
          <div className="ai-config-heading"><Sparkles size={17} /><strong>使用与隐私</strong>
            <button type="button" aria-label="关闭配置说明" onClick={closeHelp}><X size={16} /></button></div>
          <p>{service}。已配置仅表示地址、模型和密钥格式通过检查，能否使用以服务商的实际响应为准。</p>
          <p>{capability} 图文模型还需兼容 Chat Completions 的 image_url 内嵌图片格式。请勿上传敏感信息。</p>
          <p>问题、当次图片和最近完成的问答会发给服务商。勾选关联导航后，还会附上最多 {catalog.length} 条网址、名称与简介。历史图片只在重试原问题时重发。</p>
          <p>此窗口保留最近 16 轮，关闭或清空后移除。本地服务不保存对话。建议核对回答中的事实和链接。</p>
          <div className="config-actions">{configure}<a className="ai-action" href="/ai-guide.html" target="_blank" rel="noopener">完整指南 <ArrowUpRight size={14} /></a>
            <button type="button" className="ai-action" disabled={!status || pending} onClick={() => refreshStatus(n => n + 1)}>重新检查配置</button>
          </div>
        </section>}
        <div className="assistant-scroll" ref={log} role="log" tabIndex={0} aria-label="AI 对话" aria-live="polite" aria-busy={pending}
          hidden={settings}>
          {!turns.length ? <div className="assistant-welcome">
            <span className="assistant-orb">{!status ? <LoaderCircle size={25} className="spin" /> : <Sparkles size={27} />}</span>
            <h3>{!status ? '正在读取配置' : !status.ready ? service : images.length ? `已添加 ${images.length} 张图片` : '今天想解决什么问题？'}</h3>
            {status?.ready ? <>
              <p>{images.length ? '请检查图片中的隐私信息。发送后，服务商会收到本轮图片和问题。'
                : vision ? '可以输入问题，也可以粘贴或选择图片。' : '当前模型仅发送文字。你可以询问工具选择或工作流程。'}</p>
              {!draft && !images.length && <div className="assistant-prompts">
                {prompts.map((text) => <button key={text} type="button" onClick={() => { setDraft(text); focusInput() }}>{text}<ArrowUpRight size={16} /></button>)}
              </div>}
            </> : status && <>
              <p>在导航管理中设置服务地址、模型和密钥后即可提问。草稿会保留到关闭窗口。</p>
              <div className="config-actions">{configure}<button className="ai-action" type="button" onClick={() => refreshStatus(n => n + 1)}>重新检查配置</button></div>
            </>}
          </div> : <div className="assistant-thread">
            {turns.map((turn, index) => <div className="assistant-turn" key={turn.id}>
              <article className="assistant-message user" aria-label={data.profile.name}>
                <div className="assistant-bubble">
                  {turn.images.length > 0 && <div className="sent-images">{turn.images.map((item, i) => <img key={i} src={item.url} alt={item.name} />)}</div>}
                  {turn.text && <p>{turn.text}</p>}
                </div>
              </article>
              <article className="assistant-message assistant" aria-label="AI 助手">
                <span className="assistant-face"><Sparkles size={15} /></span>
                <div className="assistant-bubble">
                  {turn.answer && <p>{turn.answer}{turn.state === 'pending' && <span className="stream-caret" />}</p>}
                  {turn.state === 'pending' && !turn.answer && <span className="typing"><i /><i /><i /><span className="sr-only">正在生成</span></span>}
                  {turn.failure && <div className="assistant-error" role="alert">{turn.failure}</div>}
                  {turn.state === 'stopped' && <small role="status">已停止生成</small>}
                  <div className="reply-actions">
                    {turn.answer && turn.state !== 'pending' && <CopyAnswer answer={turn.answer} />}
                    {index === turns.length - 1 && (turn.state === 'stopped' || turn.state === 'error') && <>
                      <button type="button" className="ai-action" onClick={() => void submit(turn)}><RotateCcw size={14} />重试</button>
                      <button type="button" className="ai-action" onClick={() => edit(turn)}><PencilLine size={14} />编辑问题</button>
                      {configure}
                    </>}
                  </div>
                </div>
              </article>
            </div>)}
          </div>}
        </div>
        <div className="assistant-bottom">
          {showLatest && !settings && turns.length > 0 && <button className="jump-latest" type="button" onClick={jumpToLatest}><ArrowDown size={14} />回到最新</button>}
          {error && <div className="attachment-error" role="alert">{error}<button type="button" aria-label="关闭图片提示" onClick={() => setError('')}><X size={15} /></button></div>}
          <form className="assistant-composer" onSubmit={(event) => { event.preventDefault(); void submit() }}>
            {(images.length > 0 || reading) && <div className="attachment-strip" aria-label="待发送图片">
              {images.map((item, i) => <div className="attachment" key={i}>
                <img src={item.url} alt={item.name} title={item.name} />
                <button type="button" aria-label={`移除图片 ${i + 1}`} onClick={() => {
                  setImages(images.filter((_, n) => n !== i)); setError(''); focusInput()
                }}><X size={14} /></button>
              </div>)}
              {reading && <span role="status">正在读取图片…</span>}
            </div>}
            <div className="composer-row">
              <input hidden ref={fileInput} type="file" aria-label="选择图片" accept={imageTypes.join(',')} multiple disabled={!vision || reading}
                onChange={event => { void attach(Array.from(event.target.files || [])); event.target.value = '' }} />
              <button type="button" className="assistant-tool image-button" aria-label="添加图片" title={capability}
                disabled={!vision || reading || images.length >= 2} onClick={() => fileInput.current?.click()}><ImagePlus size={20} /></button>
              <textarea ref={input} data-autofocus aria-label="向 AI 提问" placeholder={vision ? '输入问题或粘贴图片' : '输入你的问题'}
                rows={1} value={draft} maxLength={4000} onChange={event => setDraft(event.target.value)} onKeyDown={onKey}
                onPaste={event => {
                  const files = Array.from(event.clipboardData.files)
                  if (files.length) { event.preventDefault(); void attach(files) }
                }} />
              {pending ? <button key="stop" className="assistant-send stop" type="button" aria-label="停止生成" title="停止生成"
                onClick={() => controller.current?.abort()}><Square size={15} fill="currentColor" /></button>
                : <button key="send" className="assistant-send" type="submit" aria-label="发送问题" title="发送问题"
                  disabled={!status || reading || (!draft.trim() && !images.length)}><ArrowUp size={20} /></button>}
            </div>
            <div className="composer-meta">
              <label title="将导航目录附在问题中发送给服务商"><input type="checkbox" checked={includeCatalog} onChange={event => setIncludeCatalog(event.target.checked)} />关联导航</label>
              {vision && <span className="image-hint">{images.length}/2 张<span> · 每张 2 MiB</span></span>}
              <span className="draft-length">{draft.length}/4000</span>
            </div>
          </form>
          <footer className="assistant-footer"><span>Enter 发送 · Shift + Enter 换行</span><span>AI 回复请核实，关闭后清空对话</span></footer>
        </div>
      </div>
    </Modal>
  )
}
