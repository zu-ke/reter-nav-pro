import { useEffect, useId, useState, type FormEvent } from 'react'
import { Check, ChevronDown, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { useApp } from './model'
import { chatApi, explain, type AIModel } from './chat'
import './ai-config.css'

type Draft = { baseUrl: string; model: string; apiKey: string; clearKey: boolean; revision?: string }
const protocolNames: Record<string, string> = {
  responses: 'Responses', chat: 'Chat Completions', messages: 'Messages',
  gemini: 'GenerateContent', dashscope: 'DashScope',
}

export function AiConfiguration() {
  const { data, save } = useApp()
  const config = data.aiConfig!
  const revision = data.configRevisions?.ai
  const [draft, setDraft] = useState<Draft | null>(null)
  const form = draft ?? { baseUrl: config.baseUrl, model: config.model, apiKey: '', clearKey: false, revision }
  const { baseUrl, apiKey, clearKey, model } = form
  const [models, setModels] = useState<AIModel[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, refreshList] = useState(0)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useId()
  const conflict = !!draft && draft.revision !== revision
  const address = baseUrl.trim().replace(/\/+$/, '')
  const token = apiKey.trim()
  const reuse = config.hasKey && address === config.baseUrl && !clearKey
  const validAddress = /^https:\/\//i.test(address) && URL.canParse(address)
    && !/[?#\\\s]/.test(address) && !new URL(address).port && !new URL(address).username && !new URL(address).password
  const canLoad = validAddress && !clearKey && (reuse || !!token) && !conflict
  const active = models.find(item => item.id === model)
  const matching = models.filter(m => m.id.toLowerCase().includes(filter.trim().toLowerCase()))
  const ready = clearKey ? !!config.model : canLoad && !!active && !loading && !error
  function update(fields: Partial<Draft>) {
    if (fields.clearKey === undefined && fields.baseUrl !== undefined && fields.baseUrl.trim().replace(/\/+$/, '') === address) {
      setDraft({ ...form, baseUrl: fields.baseUrl })
      return
    }
    if (fields.baseUrl === undefined && fields.apiKey !== undefined && fields.apiKey.trim() === token && fields.clearKey === undefined) {
      setDraft({ ...form, apiKey: fields.apiKey })
      return
    }
    if (fields.baseUrl !== undefined || fields.apiKey !== undefined || fields.clearKey !== undefined) {
      setModels([])
      setError('')
      setFilter('')
    }
    setDraft({ ...form, ...fields })
  }
  useEffect(() => {
    if (conflict) {
      setLoading(false)
      return
    }
    setModels([])
    setError('')
    setFilter('')
    setLoading(canLoad)
    if (!canLoad) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { models: list } = await chatApi<{ models: AIModel[] }>('models', 'POST',
          { baseUrl: address, apiKey: token, revision }, controller.signal)
        if (controller.signal.aborted) return
        setModels(list)
        setDraft(current => {
          if (!current || list.some(m => m.id === current.model)) return current
          return { ...current, model: list.length === 1 ? list[0].id : '' }
        })
      } catch (cause) {
        if (!controller.signal.aborted) setError(explain(cause))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, token ? 550 : 80)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [address, token, canLoad, conflict, refresh, revision])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready || busy || conflict) return
    setBusy(true)
    const saved = await save('ai-config', 'PUT', clearKey
      ? { baseUrl: config.baseUrl, model: config.model, clearKey, revision: form.revision }
      : { baseUrl: address, model, apiKey: token, protocol: active?.capabilities.protocol,
        modelInfo: active?.info, revision: form.revision },
    clearKey ? '已移除 AI 令牌' : 'AI 服务配置已保存')
    if (saved?.aiConfig) setDraft(null)
    setBusy(false)
  }
  const caps = active?.capabilities
  return <form className="surface settings-box site-settings ai-service" onSubmit={submit}>
    <div className="ai-service-title">
      <h2>AI 服务</h2>
      {config.hasKey && <span><Check size={14} />已保存 {config.keyHint}</span>}
    </div>
    <label className="field"><span>基础 URL</span>
      <input type="url" aria-label="基础 URL" autoComplete="off" spellCheck={false} required disabled={busy || clearKey}
        maxLength={500} value={baseUrl} placeholder="https://api.openai.com/v1"
        onChange={event => update({ baseUrl: event.target.value, apiKey: '', model: '' })} />
    </label>
    <label className="field"><span>API 令牌</span>
      <input type="password" aria-label="API 令牌" maxLength={500} autoComplete="new-password" disabled={busy || clearKey}
        required={!reuse && !clearKey} value={apiKey} placeholder={reuse ? '留空保留已保存的令牌' : '粘贴 API 令牌'}
        onChange={event => update({ apiKey: event.target.value, model: reuse ? config.model : '' })} />
    </label>
    {!clearKey && <div className="ai-picker">
      <div className="ai-picker-head">
        <label htmlFor={field}>模型</label>
        <span role="status">{loading ? '获取中…' : models.length ? `${models.length} 个可用` : ''}</span>
        <button type="button" disabled={loading || !canLoad || busy} className="text-button" onClick={() => refreshList(n => n + 1)}>
          {loading ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}刷新模型
        </button>
      </div>
      {models.length > 8 && <label className="ai-filter"><Search size={16} />
        <input type="search" aria-label="筛选模型" placeholder="搜索模型名称" value={filter} onChange={e => setFilter(e.target.value)} />
      </label>}
      <div className="ai-select">
        <select aria-label="模型" id={field} disabled={busy || loading || !matching.length}
          required value={matching.some(m => m.id === model) ? model : ''} onChange={e => { update({ model: e.target.value }); setFilter('') }}>
          <option value="" disabled>{loading ? '正在获取模型…' : !matching.length && filter ? '没有匹配的模型'
            : !models.length ? (model || '等待连接') : '选择模型'}</option>
          {matching.map(m => <option value={m.id} key={m.id}>{m.id}</option>)}
        </select>
        <ChevronDown aria-hidden size={16} />
      </div>
      {caps && <div className="ai-support">
        <strong>{caps.provider} · {protocolNames[caps.protocol]}</strong>
        {!!caps.thinking.length && <span>思考</span>}
        {caps.search && <span>联网</span>}
        {caps.maxImages !== 0 && <span>图片</span>}
        {caps.fileBytes > 0 && <span>{caps.fileTypes.docx ? 'PDF · Office' : 'PDF'}</span>}
      </div>}
      {!validAddress && address && <p role="alert" className="form-error">请填写 HTTPS 基础地址，使用标准端口。</p>}
      {!reuse && config.hasKey && !token && validAddress && <p className="form-error">地址已变更，请填写对应的令牌。</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
    </div>}
    {config.hasKey && <label className="config-check">
      <input type="checkbox" checked={clearKey} disabled={busy} onChange={e => update({
        baseUrl: config.baseUrl, model: config.model, apiKey: '', clearKey: e.target.checked,
      })} />移除已保存的令牌
    </label>}
    {conflict && !busy && <div role="alert" className="form-error">
      设置已在其他页面更新。当前草稿尚未保存。
      <button type="button" className="text-button" onClick={() => setDraft(null)}>放弃草稿并载入最新设置</button>
    </div>}
    <div className="settings-actions">
      <button className="btn primary" disabled={!ready || busy || conflict || !!filter.trim()}>
        {busy ? '正在保存…' : clearKey ? '确认移除令牌' : '保存 AI 配置'}
      </button>
    </div>
  </form>
}
