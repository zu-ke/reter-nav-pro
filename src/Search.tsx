import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type FormEvent } from 'react'
import { ArrowRight, ArrowUpRight, Check, ChevronDown, CornerDownLeft, Globe, Search, X } from 'lucide-react'
import { byIds, engines, findSites, go, host, keyHint, useApp, type Engine, type Site } from './model'
import { Dropdown, IconButton, Modal, SiteIcon } from './ui'
import { NightSky } from './NightSky'

function typedAddress(input: string) {
  const value = input.trim()
  if (!/^(https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}(?:[:/?#]|$)|localhost[:/])/i.test(value)) return null
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (url.hostname && !url.username && !url.password) return url.href
  } catch {
    return null
  }
  return null
}

function Finder({ modal = false }: { modal?: boolean }) {
  const { data, prefs, setPrefs, sites, open, save } = useApp()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const [focused, focus] = useState(modal)
  const [mode, setMode] = useState<Engine>(modal ? 'local' : prefs.engine)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const engine = engines[mode]
  const term = query.trim()
  const hits = term
    ? findSites(data.links, term, data.categories)
    : byIds([...new Set([...data.visits.map((v) => v.link), ...data.shortcuts, ...data.favorites])], sites)
  const rows = hits.slice(0, 5)
  const dest = term && typedAddress(term)
  const visible = focused && mode === 'local'
  const available = rows.length + (dest ? 1 : 0)
  const listId = modal ? 'dialog-suggestions' : 'suggestions'
  const selection = active < available ? active : -1
  useEffect(() => {
    if (!modal) setMode(prefs.engine)
  }, [modal, prefs.engine])

  // Keep the original text field (including an in-progress IME composition) in
  // place. Only lift the window if a short screen or soft keyboard requires it.
  useLayoutEffect(() => {
    const host = root.current
    if (!visible || modal || !host) return
    const viewport = window.visualViewport
    const fit = () => {
      const anchor = host.getBoundingClientRect().top
      const top = (viewport?.offsetTop ?? 0) + 12
      const bottom = top + (viewport?.height ?? innerHeight) - 24
      const start = Math.max(top, Math.min(anchor, bottom - 405))
      host.style.setProperty('--shift', `${start - anchor}px`)
      host.style.setProperty('--room', `${Math.floor(bottom - start)}px`)
    }
    fit()
    const measure = new ResizeObserver(fit)
    measure.observe(host)
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    window.addEventListener('scroll', fit, {passive: true})
    return () => {
      measure.disconnect()
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      window.removeEventListener('resize', fit)
      window.removeEventListener('scroll', fit)
      host.style.removeProperty('--shift')
      host.style.removeProperty('--room')
    }
  }, [visible, modal])
  useEffect(() => {
    if (!focused || modal) return
    const close = (e: Event) => {
      const target = e.target as HTMLElement
      if (!root.current?.contains(target) && !target.closest('.engine-panel')) {
        focus(false)
        setActive(-1)
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('focusin', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('focusin', close)
    }
  }, [focused, modal])

  function finish() {
    if (modal) open(null)
    else {
      if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement)?.blur()
      focus(false)
      setActive(-1)
      setQuery('')
    }
  }
  function jump(url: string, site?: Site) {
    if (site) void save(`visits/${site.id}`, 'POST')
    if (prefs.newTab) window.open(url, '_blank', 'noopener,noreferrer')
    else location.assign(url)
    finish()
  }
  function results() {
    if (!term) return
    go(`search/${encodeURIComponent(term)}`)
    finish()
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!term && selection < 0) {
      input.current?.focus()
      focus(true)
      return
    }
    if (mode !== 'local') jump(engine.prefix + encodeURIComponent(term))
    else if (visible && rows[selection]) jump(rows[selection].url, rows[selection])
    else if (dest && (selection === rows.length || !hits.length)) jump(dest)
    else results()
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || document.querySelector('.engine-panel')) return
    if (e.key === 'Escape' && !modal) {
      e.preventDefault()
      finish()
    } else if (e.target === input.current && mode === 'local' && available && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      const next = e.key === 'ArrowDown' ? (selection + 1) % available : selection <= 0 ? available - 1 : selection - 1
      focus(true)
      setActive(next)
      requestAnimationFrame(() => {
        const item = list.current?.children[next]
        if (item) item.scrollIntoView({block: 'nearest', behavior: 'instant'})
      })
    }
  }
  function changeQuery(value: string) {
    setQuery(value)
    setActive(-1)
    focus(true)
    if (list.current) list.current.scrollTop = 0
  }
  return (
    <div className={`finder ${modal ? 'finder-modal' : ''} ${visible ? 'finder-open' : ''}`} ref={root} onKeyDown={onKey}>
      {visible && !modal && <div aria-hidden="true" className="search-curtain" onClick={finish} />}
      <div className="search-window">
        <form className="search-box" onSubmit={submit} role="search">
          <button type="submit" tabIndex={-1} className="search-submit" title="搜索" aria-label="搜索">
            <Search size={22} />
          </button>
          <input
            ref={input}
            id={modal ? 'dialog-search' : 'home-search'}
            placeholder={mode === 'local' ? '搜索应用、网址或关键词' : `使用${engine.name}搜索网页`}
            data-autofocus={modal ? 'true' : undefined}
            aria-label="搜索应用、网址或关键词"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={256}
            role="combobox"
            aria-controls={visible ? listId : undefined}
            aria-expanded={visible}
            aria-autocomplete="list"
            aria-activedescendant={visible && selection >= 0 ? `${listId}-${selection}` : undefined}
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            onFocus={() => focus(true)}
            onClick={() => focus(true)}
          />
          {query ? (
            <IconButton className="clear-search" title="清空搜索" onClick={() => {
              changeQuery('')
              input.current?.focus()
            }}><X size={15} /></IconButton>
          ) : !modal && !visible && (
            <label htmlFor="home-search"><kbd>{keyHint}</kbd></label>
          )}
          {!modal && (
            <>
              <span className="engine-rule" />
              <Dropdown label={`${engine.name}，切换搜索引擎`} className="engine" panelClass="engine-panel"
                trigger={<>{mode !== 'local' && <img src={engine.src} alt="" />}{engine.name}<ChevronDown size={15} /></>}>
                {(close) => (Object.keys(engines) as Engine[]).map((id) => (
                  <button key={id} onClick={() => {
                    close()
                    setMode(id)
                    setActive(-1)
                    void setPrefs({engine: id}).then((ok) => { if (!ok) setMode(prefs.engine) })
                    input.current?.focus()
                  }}>
                    <img src={engines[id].src} alt="" />
                    {id === 'local' ? '站内搜索' : engines[id].name}
                    {mode === id && <Check size={15} />}
                  </button>
                ))}
              </Dropdown>
            </>
          )}
        </form>
        {visible && (
          <div className="suggestions">
            <div className="suggestion-label" aria-live="polite">
              {term ? `找到 ${hits.length} 个相关应用` : '常用应用'}
            </div>
            <div role="listbox" ref={list} id={listId} aria-label="搜索建议">
              {rows.map((site, index) => (
                <button type="button" tabIndex={-1} className="suggestion" id={`${listId}-${index}`}
                  role="option" aria-selected={selection === index} key={site.id}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => setActive(index)} onClick={() => jump(site.url, site)}>
                  <SiteIcon site={site} size={26} />
                  <b>{site.name}</b>
                  <small>{host(site.url)}</small>
                  {selection === index ? <CornerDownLeft size={16} /> : <ArrowUpRight size={16} />}
                </button>
              ))}
              {dest && (
                <button type="button" tabIndex={-1} className="suggestion" id={`${listId}-${rows.length}`}
                  role="option" aria-selected={selection === rows.length}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => setActive(rows.length)} onClick={() => jump(dest)}>
                  <Globe size={20} /><b>直接访问</b><small>{dest}</small><ArrowUpRight size={16} />
                </button>
              )}
              {!available && <p role="option" aria-selected={false} aria-disabled="true" className="nothing">
                {term ? '没有找到匹配的应用，试试其他关键词' : '输入关键词开始查找'}
              </p>}
            </div>
            <div className="search-footer">
              {term && hits.length > 0 && (
                <button type="button" className="results-link" onMouseMove={() => setActive(-1)} onClick={results}>
                  查看全部搜索结果 <ArrowRight size={15} />
                </button>
              )}
              {!modal && <button className="exit-finder" onClick={finish}><kbd>Esc</kbd> 关闭</button>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function SearchDialog() {
  return (
    <Modal title="搜索应用" wide className="search-dialog">
      <Finder modal />
    </Modal>
  )
}

function Greeting() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let timer: number
    function update() {
      clearTimeout(timer)
      const t = new Date()
      setNow(t)
      timer = window.setTimeout(update, 60000 - t.getSeconds() * 1000 - t.getMilliseconds())
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  const hour = now.getHours()
  const greeting = hour < 5 ? '夜深了' : hour < 9 ? '早上好' : hour < 12 ? '上午好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  const day = now.toLocaleDateString('zh-CN', {month:'long',day:'numeric',weekday:'long'})
  const time = now.toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
  return (
    <>
      <time className="local-time" dateTime={now.toISOString()}>{day}<span aria-hidden="true"/>{time}</time>
      <h1>{greeting}</h1>
    </>
  )
}
export function Hero() {
  const orbitAnchor = useRef<HTMLDivElement>(null)
  return (
    <section className="hero">
      <NightSky anchor={orbitAnchor} />
      <div className="hero-layout">
        <div className="orbit-anchor" ref={orbitAnchor} aria-hidden="true" />
        <div className="hero-content">
          <Greeting />
          <Finder />
        </div>
      </div>
    </section>
  )
}
