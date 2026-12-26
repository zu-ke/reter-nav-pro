import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Eye, EyeOff, KeyRound, LoaderCircle } from 'lucide-react'
import { api, ApiError, Store, type Data, type DialogState, type Save } from './model'
import { Brand, IconButton, Toast } from './ui'
import { Shell } from './Shell'
import { Dialogs } from './Dialogs'
import { NightSky } from './NightSky'
import './base.css'
import './shell.css'
import './workspace.css'
import './panels.css'
import './search.css'
import './assistant.css'
import './responsive.css'

function route() {
  const hash = location.hash.replace(/^#\/?/, '')
  if (hash === 'settings' || hash.startsWith('settings/')) return 'manage/preferences'
  if (hash === 'manage') return 'manage/links'
  return hash || 'home'
}

function SignIn({ onSuccess, setup = false }: { onSuccess: (data: Data) => void; setup?: boolean }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [visible, toggle] = useState(false)
  const [busy, working] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (setup && password !== confirm) {
      setError('两次输入的密码不一致')
      return
    }
    working(true)
    setError('')
    try {
      onSuccess(await api(setup ? 'setup' : 'session', 'POST', setup ? { password } : { username: 'admin', password }))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '暂时无法连接，请稍后重试')
    } finally {
      working(false)
    }
  }
  return (
    <main className="auth-page">
      <NightSky scene="horizon" />
      <form className="auth-card" onSubmit={submit}>
        <Brand />
        <h1>{setup ? '设置管理员密码' : '管理员登录'}</h1>
        <p>{setup ? '首次访问，请创建只有你知道的管理密码' : '登录你的个人导航空间'}</p>
        <div className="auth-field">
          <KeyRound size={18} />
          <input
            aria-label="密码"
            placeholder="密码"
            autoComplete={setup ? 'new-password' : 'current-password'}
            required
            maxLength={128}
            minLength={8}
            type={visible ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <IconButton title={visible ? '隐藏密码' : '显示密码'} onClick={() => toggle(!visible)}>
            {visible ? <EyeOff size={17} /> : <Eye size={17} />}
          </IconButton>
        </div>
        {setup && (
          <div className="auth-field">
            <KeyRound size={18} />
            <input
              aria-label="再次输入管理员密码"
              placeholder="再次输入管理员密码"
              autoComplete="new-password"
              required
              maxLength={128}
              minLength={8}
              type={visible ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {busy && <LoaderCircle size={16} className="spin" />}{setup ? '创建管理员密码' : '登录'}
        </button>
      </form>
    </main>
  )
}

function App() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [page, setPage] = useState(route)
  const [dialog, open] = useState<DialogState | null>(null)
  const [toast, setToast] = useState<{ text: string; warn: boolean } | null>(null)
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const timer = useRef<number | undefined>(undefined)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const bc = useRef<BroadcastChannel | null>(null)
  const notify = useCallback((text: string, warn = false) => {
    clearTimeout(timer.current)
    setToast({ text, warn })
    timer.current = window.setTimeout(() => setToast(null), warn ? 4300 : 2400)
  }, [])
  function authRequired() {
    setData(null)
    setError('auth')
    open(null)
  }
  const reload = useCallback(() => {
    queue.current = queue.current.then(async () => {
      try {
        setData(await api('state'))
        setError('')
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          try {
            const status = await api('setup')
            setData(null)
            setError(status.needsSetup ? 'setup' : 'auth')
          } catch { setError('暂时无法连接本地服务') }
        }
        else setError('暂时无法连接本地服务')
      }
    })
  }, [])
  const save = useCallback<Save>(
    (path, method, values, message) => {
      const result = queue.current.then(async () => {
        try {
          const next = await api(path, method, values)
          setData(next)
          setError('')
          bc.current?.postMessage('refresh')
          if (next.message || message) notify(next.message || message!)
          return next
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) authRequired()
          else {
            if (err instanceof ApiError && err.status === 409 && (path === 'brand' || path === 'ai-config')) reload()
            notify(err instanceof ApiError ? err.message : '操作未保存，请检查本地服务', true)
          }
          return null
        }
      })
      queue.current = result
      return result
    },
    [notify, reload],
  )
  useEffect(() => {
    reload()
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(scheme.matches)
    const onHash = () => {
      setPage(route())
      open(null)
      window.scrollTo({ top: 0, behavior: 'instant' })
      document.getElementById('main-content')?.focus({ preventScroll: true })
    }
    const onFocus = () => {
      if (document.visibilityState === 'visible') reload()
    }
    if ('BroadcastChannel' in window) {
      bc.current = new BroadcastChannel('starship-state')
      bc.current.onmessage = reload
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('pageshow', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    scheme.addEventListener('change', update)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('pageshow', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
      scheme.removeEventListener('change', update)
      bc.current?.close()
    }
  }, [reload])
  const search = useCallback(() => {
    const field = document.getElementById('home-search') as HTMLInputElement | null
    if (field && field.getBoundingClientRect().top >= (document.querySelector('.topbar')?.clientHeight ?? 60)) {
      field.focus()
      field.select()
    } else if (field && document.activeElement === field) field.select()
    else open({ kind: 'search' })
  }, [])
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (dialog || !data || e.isComposing || document.querySelector('.sidebar.mobile-open')) return
      const element = e.target as HTMLElement
      const typing = /INPUT|TEXTAREA|SELECT/.test(element.tagName) || element.isContentEditable
      if ((e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) || (!typing && e.key === '/')) {
        e.preventDefault()
        search()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, data, search])
  const theme = data?.profile.prefs.theme
  const dark = !theme || theme === 'dark' || (theme === 'system' && systemDark)
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.querySelector('meta[name=theme-color]')?.setAttribute('content',
      dark || page === 'home' ? '#070a10' : '#f5f6f9')
  }, [dark, page])
  const sites = useMemo(() => new Map(data?.links.map((s) => [s.id, s])), [data])
  const dismiss = useCallback(() => {
    if (dialog?.kind === 'link' && dialog.shortcutDraft)
      open({ kind: 'shortcuts', ids: dialog.shortcutDraft })
    else open(null)
  }, [dialog])
  async function logout() {
    try {
      await queue.current
      await api('session', 'DELETE')
      authRequired()
      location.hash = '/home'
      bc.current?.postMessage('refresh')
    } catch {
      notify('退出失败，请稍后再试', true)
    }
  }
  if (!data) {
    if (error === 'auth' || error === 'setup')
      return (
        <SignIn
          setup={error === 'setup'}
          onSuccess={(state) => {
            setData(state)
            setError('')
            bc.current?.postMessage('refresh')
          }}
        />
      )
    return (
      <main className="loading">
        <Brand />
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button className="btn primary" onClick={reload}>
              重新连接
            </button>
          </>
        ) : (
          <>
            <LoaderCircle aria-hidden="true" className="spin" />
            <span role="status" className="sr-only">正在加载导航</span>
          </>
        )}
      </main>
    )
  }
  return (
    <Store.Provider
      value={{
        data,
        page,
        sites,
        isAdmin: data.profile.role === 'admin',
        save,
        prefs: data.profile.prefs,
        dark,
        setPrefs: (change, message) => save('preferences', 'PUT', change, message),
        notify,
        open,
        dismiss,
        logout,
        search,
      }}
    >
      <Shell />
      {dialog && <Dialogs key={dialog.kind} dialog={dialog} />}
      {toast && <Toast {...toast} />}
      {error && (
        <button className="offline" onClick={reload}>
          {error}，点击重试
        </button>
      )}
    </Store.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
