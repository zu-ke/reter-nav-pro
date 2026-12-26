import {
  Component, lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type ReactNode,
} from 'react'
import {
  ArrowDown, ArrowUp, ChevronDown, FileText, Globe, LoaderCircle, Paperclip, PencilLine,
  RefreshCw, RotateCcw, Settings2, SlidersHorizontal, Sparkles, Square, Trash2, X,
} from 'lucide-react'
import { Modal } from './ui'
import { ApiError, useApp } from './model'
import { CopyButton } from './CopyButton'
import {
  chatApi, checkAttachments, explain, fileSize, fileTypes, initialOptions, mb, messagesFor, readAttachments, readReply,
  type Attachment, type Capabilities, type ChatOptions, type Question, type Source, type Status, type Turn,
} from './chat'

const Markdown = lazy(() => import('./Markdown'))
const thoughtNames: Record<string, string> = {
  auto: '模型默认', adaptive: '自适应', between_tools: '仅工具间思考', enabled: '开启', disabled: '关闭', minimal: '极低',
  low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高',
}
const configIssues: Record<string, string> = {
  'missing-key': '请先连接 AI 服务', 'missing-model': '请选择对话模型', 'invalid-endpoint': 'AI 地址无效',
}
const formatNames = (mode: string) => <option value={mode} key={mode}>{thoughtNames[mode] || mode}</option>
function allowedEfforts(caps: Capabilities, options: ChatOptions) {
  return caps.efforts.filter(value =>
    !(options.search && caps.family === 'openai' && value === 'minimal') &&
    (caps.family !== 'anthropic' || !['enabled', 'disabled', 'between_tools'].includes(options.thinking) ||
      !['xhigh', 'max'].includes(value)))
}

function SwitchRow({ label, checked, change, disabled }: {
  label: string; checked: boolean; change: (value: boolean) => void; disabled?: boolean
}) {
  return <label className="chat-control"><span>{label}</span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => change(e.target.checked)} />
  </label>
}

function Controls({ caps, options, onChange, busy, close }: {
  caps: Capabilities; options: ChatOptions; onChange: (v: Partial<ChatOptions>) => void; busy: boolean; close: () => void
}) {
  return <section className="chat-controls" aria-label="对话设置">
    <header><strong>对话设置</strong>
      <button className="ai-icon" aria-label="收起对话设置" type="button" onClick={close}><X size={17} /></button>
    </header>
    {!!caps.thinking.length && <label className="chat-control"><span>思考类型</span>
      <select value={options.thinking} disabled={busy} onChange={e => onChange({ thinking: e.target.value as ChatOptions['thinking'] })}>
        {['auto', ...caps.thinking].map(formatNames)}
      </select>
    </label>}
    {!!caps.efforts.length && <label className="chat-control"><span>思考程度</span>
      <select value={options.effort} disabled={busy || options.thinking === 'disabled'} onChange={e => onChange({ effort: e.target.value })}>
        {['auto', ...allowedEfforts(caps, options)].map(formatNames)}
      </select>
    </label>}
    <SwitchRow label={caps.streamOnly ? '仅支持流式输出' : '流式输出'} checked={options.stream}
      change={stream => onChange({ stream })} disabled={busy || caps.streamOnly} />
    <SwitchRow label="关联导航" checked={options.catalog} change={catalog => onChange({ catalog })} disabled={busy} />
    {options.catalog && <p>将随问题发送站内网址、名称和简介。</p>}
    <div className="chat-limit">
      {caps.maxImages !== 0 && <span>图片{caps.maxImages !== null && `最多 ${caps.maxImages} 张`} · 单张 ≤ {mb(caps.imageBytes)}</span>}
      {caps.fileBytes > 0 && <span>{Object.keys(caps.fileTypes).join(' / ').toUpperCase()}
        {caps.maxFiles && ` · ${caps.maxFiles} 个`} · {caps.family === 'openai' ? '合计' : '单个'} ≤ {mb(caps.fileBytes)}
        {caps.pdfPages ? ` · PDF ${caps.pdfPages} 页` : ''}</span>}
      <span>文本附件 ≤ {mb(caps.textBytes)} · 请求 ≤ {mb(caps.maxBytes)}</span>
    </div>
  </section>
}

const Files = memo(function Files({ files, remove }: { files: Attachment[]; remove?: (index: number) => void }) {
  return <div className={remove ? 'attachment-strip' : 'sent-images'} aria-label={remove ? '待发送附件' : '已发送附件'}>
    {files.map((file, i) => <div key={`${i}-${file.name}`} className={`attachment ${file.kind}`} title={file.name}>
      {file.kind === 'image' ? <img src={file.url} alt={file.name} loading="lazy" /> : <>
        <FileText size={21} /><div><span>{file.name}</span><small>{fileSize(file.size)}</small></div>
      </>}
      {remove && <button type="button" aria-label={`移除${file.kind === 'image' ? '图片' : '文件'} ${i + 1}`} onClick={() => remove(i)}>
        <X size={13} />
      </button>}
    </div>)}
  </div>
})

function RichText({ children }: { children: string }) {
  return <MarkdownBoundary fallback={<div className="plain-reply">{children}</div>}>
    <Suspense fallback={<div className="plain-reply">{children}</div>}><Markdown text={children} /></Suspense>
  </MarkdownBoundary>
}

class MarkdownBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

function Reply({ turn, children }: { turn: Turn; children?: ReactNode }) {
  const generating = turn.state === 'pending'
  const [expanded, setExpanded] = useState(false)
  return <article className="assistant-message assistant" aria-label="AI 助手">
    {turn.thinking && <details className="chat-thought" onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary><ChevronDown size={14} />{generating && !turn.answer ? '思考中' : '思考内容'}</summary>
      {expanded && <RichText>{turn.thinking}</RichText>}
    </details>}
    {turn.answer && <RichText>{turn.answer}</RichText>}
    {generating && !turn.answer && !turn.thinking &&
      <span className="typing" role="status"><i /><i /><i /><span className="sr-only">正在生成</span></span>}
    {!!turn.sources.length && <div className="answer-sources" aria-label="搜索来源">{turn.sources.map(({ url, title }) =>
      <a key={url} href={url} title={title} target="_blank" rel="noopener noreferrer"><Globe size={13} />{title}</a>)}</div>}
    {turn.failure && <div className="assistant-error" role="alert">{turn.failure}</div>}
    {turn.state === 'stopped' && <small role="status">已停止生成</small>}
    <div className="reply-actions">
      {turn.answer && !generating && <CopyButton text={turn.answer} label="复制回答" />}
      {children}
    </div>
  </article>
}

export function Assistant() {
  const { data, dismiss } = useApp()
  const [status, setStatus] = useState<Status | null>(null)
  const [refresh, refreshStatus] = useState(0)
  const [statusError, setStatusError] = useState('')
  const [options, setOptions] = useState<ChatOptions>(initialOptions)
  const [saving, setSaving] = useState(false)
  const [settings, setSettings] = useState(false)
  const [draft, setDraft] = useState('')
  const [draftRevision, setDraftRevision] = useState<string>()
  const [files, setFiles] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [error, setError] = useState('')
  const [showLatest, setShowLatest] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const controller = useRef<AbortController | null>(null)
  const sequence = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const settingsButton = useRef<HTMLButtonElement>(null)
  const revision = data.configRevisions?.ai
  const activeRevision = useRef(revision)
  activeRevision.current = revision
  const hasTurns = turns.length > 0
  const pending = turns.at(-1)?.state === 'pending'
  const caps = status?.capabilities
  const ready = status?.ready && !!caps
  const staleDraft = !!(draft || files.length) && !!draftRevision &&
    (draftRevision !== revision || !!status && draftRevision !== status.revision)
  const canSend = ready && !saving && !reading && !pending && !staleDraft && (!!draft.trim() || !!files.length)
  const focusInput = () => input.current?.focus({ preventScroll: true })
  const catalog = useMemo(() => {
    const lines: string[] = []
    let size = 0
    for (const site of data.links.slice(0, 80)) {
      const line = `${site.name}｜${site.url.split(/[?#]/)[0]}｜${site.description}`
      size += line.length + 1
      if (size > 5000) break
      lines.push(line)
    }
    return lines.join('\n')
  }, [data.links])

  useEffect(() => {
    const check = new AbortController()
    setStatus(null)
    setStatusError('')
    setSettings(false)
    setSaving(false)
    setDraftRevision(current => current && (draft || files.length) ? current : undefined)
    chatApi<Status>('status?details=1', 'GET', undefined, check.signal).then(result => {
      if (check.signal.aborted) return
      setStatus(result)
      if (draft || files.length) setDraftRevision(current => current || result.revision)
      if (result.ready) setOptions(result.options)
      else setStatusError(configIssues[result.reason || ''] || '请先连接 AI 服务')
    }).catch(cause => { if (!check.signal.aborted) setStatusError(explain(cause)) })
    return () => check.abort()
  }, [revision, refresh])
  useEffect(() => {
    if (staleDraft) setError('AI 服务已更换。未发送内容已锁定，请确认后清除。')
  }, [staleDraft])
  useEffect(() => () => { controller.current?.abort(); controller.current = null }, [])
  useEffect(() => {
    if (!settings) return
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) setSettings(false)
    }
    // Disabling a switch while saving can move focus to the document body.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      closeSettings()
    }
    document.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [settings])

  useLayoutEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    input.current.style.height = `${input.current.scrollHeight}px`
  }, [draft])
  useLayoutEffect(() => {
    if (follow.current && log.current && turns.length) log.current.scrollTop = log.current.scrollHeight
  }, [turns, files, error, draft])
  useLayoutEffect(() => {
    const viewport = log.current
    if (!viewport || !hasTurns) return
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
  }, [hasTurns])

  function closeSettings() {
    setSettings(false)
    settingsButton.current?.focus()
  }
  function jumpToLatest() {
    follow.current = true
    setShowLatest(false)
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }
  function clear() {
    setTurns([])
    setFiles([])
    setDraft('')
    setDraftRevision(undefined)
    setError('')
    setSettings(false)
    jumpToLatest()
    focusInput()
  }
  async function changeOptions(update: Partial<ChatOptions>) {
    if (!status || !caps || saving) return
    const next = { ...options, ...update }
    if (next.thinking === 'disabled' || !allowedEfforts(caps, next).includes(next.effort)) next.effort = 'auto'
    if (caps.family === 'kimi' && /k2\.5/i.test(status.model || '')) {
      if (update.search) next.thinking = 'disabled'
      if (update.thinking === 'enabled') next.search = false
    }
    setError('')
    setSaving(true)
    setOptions(next)
    try {
      const saved = await chatApi<Pick<Status, 'version' | 'options'>>('options', 'PUT',
        { revision: status.revision, version: status.version, options: next })
      setStatus(current => current === status ? { ...current, ...saved } : current)
    } catch (cause) {
      setOptions(options)
      setError(explain(cause))
      if (cause instanceof ApiError && cause.status === 409) refreshStatus(n => n + 1)
    } finally { setSaving(false) }
  }
  async function attach(selected: File[]) {
    if (!caps || !selected.length || reading || pending) return
    setReading(true)
    setError('')
    const boundRevision = status.revision
    try {
      const added = await readAttachments(selected, files, caps)
      if (activeRevision.current !== boundRevision) {
        setError('AI 服务已切换，未发送的附件已取消。请重新选择附件。')
        return
      }
      setDraftRevision(current => current || boundRevision)
      setFiles(current => [...current, ...added])
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法读取附件') }
    finally { setReading(false); focusInput() }
  }
  function recall(turn: Turn) {
    if (draft || files.length) return setError('输入框中已有草稿，请先处理后再回填。')
    setError('')
    setDraft(turn.text)
    setDraftRevision(turn.revision)
    setFiles(turn.files)
    focusInput()
  }
  async function submit(retry?: Turn) {
    if (controller.current || reading || saving || !status?.ready || !caps || !status.model) return
    const question: Question = retry ?? { text: draft.trim(), files }
    if (!question.text && !question.files.length) return
    if (!retry && (staleDraft || !!draftRevision && draftRevision !== status.revision)) {
      setError('AI 服务已更换。此草稿和附件尚未发送，请先清除后重新输入。')
      return
    }
    if (retry && retry.revision !== status.revision) return setError('模型配置已更改，请回填问题后确认发送。')
    try { checkAttachments(question.files, caps) }
    catch (cause) { return setError(cause instanceof Error ? cause.message : '附件不符合当前模型要求') }
    const requestOptions = retry?.options ?? options
    const index = retry ? turns.indexOf(retry) : turns.length
    const history = turns.slice(0, index).filter(t => t.revision === status.revision)
    const request = JSON.stringify({
      revision: status.revision, options: requestOptions,
      messages: messagesFor(history, question), context: requestOptions.catalog ? catalog : '',
    })
    if (new Blob([request]).size > caps.maxBytes) return setError(`请求超过 ${mb(caps.maxBytes)}，请减少附件`)
    setError('')
    setSettings(false)
    if (!retry) { setDraft(''); setFiles([]); setDraftRevision(undefined) }
    // Retrying an older question never discards later turns or an existing draft.
    const previous = retry && index === turns.length - 1 ? turns.slice(0, index) : turns
    const visible = previous.slice(-31)
    const turn: Turn = {
      id: ++sequence.current, text: question.text, files: question.files, options: requestOptions,
      revision: status.revision, model: status.model, answer: '', thinking: '', sources: [], state: 'pending',
    }
    const abort = new AbortController()
    controller.current = abort
    setTurns([...visible, turn])
    jumpToLatest()
    focusInput()
    let answer = '', thinking = ''
    let sources: Source[] = []
    let timer: number | undefined
    function flush(changes: Partial<Turn> = {}) {
      clearTimeout(timer)
      timer = undefined
      if (controller.current === abort) setTurns([...visible, { ...turn, answer, thinking, sources, ...changes }])
    }
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: requestOptions.stream ? 'text/event-stream' : 'application/json' },
        body: request, signal: abort.signal,
      })
      await readReply(response, part => {
        answer += part.text || ''
        thinking += part.thinking || ''
        if (part.sources) sources = part.sources.filter(s => /^https?:\/\//i.test(s.url))
        if (timer === undefined) timer = window.setTimeout(flush, answer.length > 12000 ? 150 : 50)
      })
      flush({ state: 'done' })
    } catch (cause) {
      if (abort.signal.aborted) flush({ state: 'stopped' })
      else {
        flush({ state: 'error', failure: explain(cause) })
        if (cause instanceof ApiError && cause.status === 409) refreshStatus(n => n + 1)
      }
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

  const toolbar = <div className="assistant-tools">
    {(hasTurns || files.length > 0 || !!draft) && <button type="button" className="ai-icon" title="清空对话" aria-label="清空对话"
      disabled={pending || reading} onClick={clear}><Trash2 size={17} /></button>}
  </div>
  const configure = <a className="ai-action" href="#/manage/ai" onClick={dismiss}><Settings2 size={15} />配置 AI 服务</a>
  const identity = status?.model ? <span className="ai-model" title={status.model}>{status.model}</span> : undefined
  return <Modal title="AI 助手" description={identity} toolbar={toolbar} wide className="ai-dialog">
    <div className="assistant-layout">
      <div className="assistant-scroll" role="log" ref={log} tabIndex={0} aria-label="AI 对话" aria-busy={pending}>
        {!hasTurns ? <div className="assistant-welcome">
          <div className="chat-mark">{!status && !statusError ? <LoaderCircle className="spin" size={26} /> : <Sparkles size={27} strokeWidth={1.55} />}</div>
          <h3>{ready ? '有什么可以帮你？' : statusError || '正在连接…'}</h3>
          {statusError && <div className="chat-connect">{configure}
            <button className="ai-action" type="button" onClick={() => refreshStatus(n => n + 1)}><RefreshCw size={14} />重新检查</button>
          </div>}
        </div> : <div className="assistant-thread">
          {turns.map(turn => <div className="assistant-turn" key={turn.id}>
            <article className="assistant-message user" aria-label="我的问题">
              <div className="assistant-bubble">
                {!!turn.files.length && <Files files={turn.files} />}
                {turn.text && <p>{turn.text}</p>}
              </div>
              <div className="reply-actions">
                <CopyButton text={turn.text || turn.files.map(f => f.name).join('\n')} label="复制问题" />
                <button type="button" className="ai-action" aria-label="回填问题" title="回填问题" disabled={reading || pending} onClick={() => recall(turn)}>
                  <PencilLine size={14} />回填</button>
                <button type="button" className="ai-action" aria-label="重试" title={`使用原选项重试 · ${turn.model}`}
                  disabled={!ready || reading || saving || pending} onClick={() => void submit(turn)}><RotateCcw size={14} />重试</button>
              </div>
            </article>
            <Reply turn={turn}>{turn.failure && <>
              <button type="button" className="ai-action" aria-label="重新生成回答"
                disabled={!ready || reading || saving || pending} onClick={() => void submit(turn)}>
                <RotateCcw size={14} />重新生成</button>
              {configure}
            </>}</Reply>
          </div>)}
        </div>}
      </div>
      <div className="assistant-bottom">
        {showLatest && hasTurns && <button className="jump-latest" type="button" onClick={jumpToLatest}><ArrowDown size={14} />回到最新</button>}
        {(error || (hasTurns && statusError)) && <div className="attachment-error" role="alert">{error || statusError}
          {staleDraft ? <button type="button" className="ai-action" onClick={() => {
            setDraft(''); setFiles([]); setDraftRevision(undefined); setError(''); focusInput()
          }}>清除旧草稿和附件</button>
            : error ? <button type="button" aria-label="关闭提示" onClick={() => setError('')}><X size={16} /></button> : configure}
        </div>}
        <form className="assistant-composer" onSubmit={e => { e.preventDefault(); void submit() }}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={event => { event.preventDefault(); void attach(Array.from(event.dataTransfer.files)) }}>
          {!!files.length && <Files files={files} remove={i => {
            setFiles(current => current.filter((_, index) => index !== i))
            setError('')
            focusInput()
          }} />}
          <textarea ref={input} data-autofocus rows={1} maxLength={4000} value={draft} aria-label="向 AI 提问"
            placeholder="输入消息…" onKeyDown={onKey} onChange={e => {
              if (!draft && e.target.value && status) setDraftRevision(status.revision)
              setDraft(e.target.value)
              setError('')
            }}
            onPaste={e => {
              const items = Array.from(e.clipboardData.files)
              if (items.length) { e.preventDefault(); void attach(items) }
            }} />
          <div className="composer-row">
            <input hidden ref={filePicker} type="file" multiple accept={caps && fileTypes(caps)} aria-label="选择附件"
              onChange={e => { void attach(Array.from(e.target.files || [])); e.target.value = '' }} />
            <button className="ai-icon" type="button" title="添加附件" aria-label="添加附件"
              disabled={!ready || reading || pending} onClick={() => filePicker.current?.click()}>
              {reading ? <LoaderCircle size={18} className="spin" /> : <Paperclip size={18} />}</button>
            {caps?.search && <button type="button" className="chat-search" aria-label="联网搜索" title="联网搜索"
              aria-pressed={options.search} disabled={saving || pending} onClick={() => void changeOptions({ search: !options.search })}>
              <Globe size={16} /><span>联网</span></button>}
            <div className="settings-anchor" ref={panel}>
              <button className="chat-option" ref={settingsButton} type="button" aria-label="对话设置" title="对话设置"
                disabled={!ready} aria-expanded={settings} onClick={() => setSettings(!settings)}>
                <SlidersHorizontal size={16} />
                <span>{options.thinking === 'disabled' ? '不思考' : options.effort !== 'auto'
                  ? `${thoughtNames[options.effort]}思考` : options.thinking === 'adaptive' ? '自适应' : '设置'}</span>
              </button>
              {settings && caps && <Controls caps={caps} options={options} busy={saving || pending}
                onChange={changeOptions} close={closeSettings} />}
            </div>
            <span className="chat-mode" role="status">{saving ? '保存中' : !options.stream ? '非流式' : options.catalog ? '已关联导航' : ''}</span>
            {pending ? <button type="button" className="assistant-send" aria-label="停止生成" onClick={() => controller.current?.abort()}>
              <Square size={14} fill="currentColor" /></button> :
              <button type="submit" className="assistant-send" aria-label="发送" disabled={!canSend}><ArrowUp size={20} /></button>}
          </div>
        </form>
      </div>
    </div>
  </Modal>
}
