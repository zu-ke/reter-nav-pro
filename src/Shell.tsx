import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp, Bell, ChevronDown, CircleHelp, Clock3, FolderCog, House, LogOut,
  Menu, Sparkles, Moon, Plus, Search, Settings, Star, Sun, UserRound, X,
} from 'lucide-react'
import { go, keyHint, useApp } from './model'
import { Avatar, Brand, Dropdown, IconButton, SymbolIcon } from './ui'
import { Home, Collection } from './Workspace'
import { Manage, Preferences } from './Manage'

const mainLinks = [
  { id: 'home', name: '导航首页', icon: House },
  { id: 'favorites', name: '我的收藏', icon: Star },
  { id: 'recent', name: '最近访问', icon: Clock3 },
  { id: 'manage/links', name: '导航管理', icon: FolderCog },
]
function MainLinks({ close }: {close?: () => void}) {
  const { page, isAdmin } = useApp()
  return mainLinks.map(({ id, name, icon: Icon }) => {
    const active = page === id || (id === 'manage/links' && page.startsWith('manage/'))
    const text = !isAdmin && id === 'manage/links' ? '我的网址' : name
    return (
      <a key={id} href={`#/${id}`} aria-current={active ? 'page' : undefined} onClick={close}>
        {close && <Icon size={19} />}{text}
      </a>
    )
  })
}

function MobileMenu({ hide }: { hide: () => void }) {
  const { data, page } = useApp()
  const sidebar = useRef<HTMLElement>(null)
  useEffect(() => {
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sidebar.current?.querySelector<HTMLButtonElement>('.close-menu')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide()
      if (e.key === 'Tab') {
        const focusable = sidebar.current?.querySelectorAll<HTMLElement>('button, a[href]')
        if (!focusable?.length) return
        const first = focusable[0], last = focusable[focusable.length - 1]
        if (document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault()
          if (e.shiftKey) last.focus()
          else first.focus()
        }
      }
    }
    const desktop = window.matchMedia('(min-width: 901px)')
    const resized = () => { if (desktop.matches) hide() }
    desktop.addEventListener('change', resized)
    window.addEventListener('keydown', key)
    return () => {
      document.body.style.overflow = overflow
      desktop.removeEventListener('change', resized)
      window.removeEventListener('keydown', key)
      document.querySelector<HTMLButtonElement>('.menu-toggle')?.focus({ preventScroll: true })
    }
  }, [hide])
  return (
    <>
      <div className="nav-shade" onClick={hide} />
      <aside className="sidebar mobile-open" aria-label="工作空间导航" aria-modal="true" role="dialog" ref={sidebar}>
        <div className="brand-row" onClick={hide}>
          <Brand />
          <IconButton title="收起菜单" className="close-menu" onClick={hide}><X size={20} /></IconButton>
        </div>
        <nav className="menu-links" aria-label="主导航">
          <MainLinks close={hide} />
          <h2>应用分类</h2>
          {data.categories.map((cat) => (
            <a key={cat.id} href={`#/category/${cat.id}`}
              aria-current={page === `category/${cat.id}` ? 'page' : undefined} onClick={hide}>
              <SymbolIcon icon={cat.icon} size={19} /><span className="truncate">{cat.name}</span>
            </a>
          ))}
        </nav>
        <a className="drawer-settings" href="#/settings" onClick={hide}><Settings size={19} />偏好设置</a>
      </aside>
    </>
  )
}

function Account() {
  const { data, isAdmin, open, logout } = useApp()
  const { profile } = data
  return (
    <Dropdown
      label={`${profile.name} 个人菜单`}
      className="account"
      trigger={<><Avatar user={profile} size={32} /><ChevronDown size={14} /></>}
    >
      {(close) => (
        <>
          <div className="menu-identity">
            <strong>{profile.name}</strong>
            <span>{data.workspace} · {isAdmin ? (profile.username ? '管理员' : '本地管理员') : '普通成员'}</span>
          </div>
          <div className="menu-line" />
          <button onClick={() => { close(); go('settings') }}><UserRound size={16} />个人资料</button>
          <button onClick={() => { close(); go('settings/preferences') }}><Settings size={16} />偏好设置</button>
          <button onClick={() => { close(); open({kind:'help'}) }}><CircleHelp size={16} />使用帮助</button>
          {profile.username && (
            <>
              <div className="menu-line" />
              <button onClick={() => { close(); logout() }}><LogOut size={16} />退出登录</button>
            </>
          )}
        </>
      )}
    </Dropdown>
  )
}

function Header({ show }: { show: () => void }) {
  const { data, page, open, dark, setPrefs, search, isAdmin } = useApp()
  const [scrolled, setScrolled] = useState(false)
  const [extraSearch, showSearch] = useState(false)
  const category = data.categories.find((c) => `category/${c.id}` === page)
  const region = page === 'category/ai-global' ? '海外 AI' : page === 'category/ai-cn' ? '国内 AI' : ''
  const current = category?.name || region || (page.startsWith('manage/') ? isAdmin ? '导航管理' : '我的网址'
    : page.startsWith('settings') ? '偏好设置' : page.startsWith('search/') ? '搜索结果'
      : mainLinks.find((item) => item.id === page)?.name || '导航首页')
  const unread = data.notices.filter((n) => !n.seen).length
  useEffect(() => {
    document.title = `${current} · ${data.brand.title}`
  }, [current, data.brand.title])
  useEffect(() => {
    const update = () => setScrolled(scrollY > 8)
    update()
    window.addEventListener('scroll', update, { passive: true })
    const field = document.getElementById('home-search')
    if (!field) {
      showSearch(true)
      return () => window.removeEventListener('scroll', update)
    }
    showSearch(false)
    const observer = new IntersectionObserver(([entry]) => showSearch(!entry.isIntersecting), {rootMargin:'-58px 0px 0px'})
    observer.observe(field)
    return () => { observer.disconnect(); window.removeEventListener('scroll', update) }
  }, [page])
  return (
    <header className={`topbar ${scrolled ? 'scrolled' : ''}`}>
      <div className="bar-inner">
        <div className="brand-group">
          <IconButton title="打开菜单" className="menu-toggle" onClick={show}><Menu size={21}/></IconButton>
          <Brand />
          {data.workspace !== '星舟科技' && data.workspace !== data.brand.title &&
            <span className="workspace-name" title={data.workspace}>{data.workspace}</span>}
        </div>
        <nav className="top-nav" aria-label="主导航"><MainLinks /></nav>
        <div className="top-tools">
          <IconButton title="打开 AI 工作助手" className="ai-trigger" onClick={() => open({kind:'ai'})}>
            <Sparkles size={18} /><span>AI 助手</span>
          </IconButton>
          {extraSearch && <IconButton title={`搜索应用 (${keyHint})`} onClick={search}><Search size={19} /></IconButton>}
          <button type="button" className="add-website" title="添加网址" aria-label="添加网址"
            onClick={() => open({ kind:'link', category:category?.id, personal:!isAdmin })}>
            <Plus size={17} /><span>添加网址</span>
          </button>
          <IconButton title={dark ? '切换浅色模式' : '切换深色模式'} className="theme-toggle"
            onClick={() => setPrefs({ theme: dark ? 'light' : 'dark' })}>
            {dark ? <Sun size={19} /> : <Moon size={18} />}
          </IconButton>
          <IconButton title="消息通知" className="notice-trigger" onClick={() => open({kind:'notices'})}>
            <Bell size={18} />{unread > 0 && <span className="alert-dot" />}
          </IconButton>
          <a className="icon-btn settings-link" title="偏好设置" aria-label="偏好设置" href="#/settings"
            aria-current={page.startsWith('settings') ? 'page' : undefined}><Settings size={19} /></a>
          <Account />
        </div>
        <span className="sr-only" aria-live="polite">{unread ? `有 ${unread} 条未读公告` : '所有公告已读'}</span>
      </div>
    </header>
  )
}

function BackToTop() {
  const [visible, show] = useState(false)
  useEffect(() => {
    const scroll = () => show(window.scrollY > 500)
    scroll()
    window.addEventListener('scroll', scroll, {passive:true})
    return () => window.removeEventListener('scroll', scroll)
  }, [])
  return visible ? (
    <IconButton title="返回顶部" className="back-top" onClick={() => window.scrollTo({
      top:0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })}>
      <ArrowUp size={19} />
    </IconButton>
  ) : null
}

export function Shell() {
  const { page } = useApp()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('starship-nav') === 'compact')
  const [mobile, setMobile] = useState(false)
  function toggle() {
    localStorage.setItem('starship-nav', collapsed ? 'full' : 'compact')
    setCollapsed(!collapsed)
  }
  useEffect(() => { setMobile(false) }, [page])
  const hide = useRef(() => setMobile(false)).current
  const manage = page.startsWith('manage/')
  const settings = page.startsWith('settings')
  const collection = page === 'favorites' || page === 'recent' || page.startsWith('category/') || page.startsWith('search/')
  const home = !manage && !settings && !collection
  return (
    <div className={`app-shell ${collapsed ? 'compact' : ''} ${home ? 'launchpad' : ''}`}>
      {mobile && <MobileMenu hide={hide} />}
      <div className="body-area" inert={mobile}>
        <Header show={() => setMobile(true)} />
        <main className="main" tabIndex={-1} id="main-content" key={page}>
          {manage ? <Manage /> : settings ? <Preferences /> : collection ? (
            <Collection collapsed={collapsed} toggle={toggle} />
          ) : <Home collapsed={collapsed} toggle={toggle} />}
        </main>
      </div>
      {!mobile && <BackToTop />}
    </div>
  )
}
