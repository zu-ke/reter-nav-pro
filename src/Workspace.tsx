import { useState, type ReactNode } from 'react'
import {
  ChevronRight,
  Clock3,
  Copy,
  Ellipsis,
  Grid2X2,
  LayoutList,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  PencilLine,
  Pin,
  PinOff,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { byIds, findSites, go, host, relativeTime, useApp, type Site } from './model'
import { Dropdown, Empty, IconButton, Select, SiteIcon, SymbolIcon, TextFilter } from './ui'
import { Hero } from './Search'

export function useSiteActions(site: Site) {
  const { data, save, open, notify } = useApp()
  const pinned = data.shortcuts.includes(site.id)
  const favorite = data.favorites.includes(site.id)
  const visit = () => {
    void save(`visits/${site.id}`, 'POST')
  }
  const toggleFavorite = () =>
    save(
      `favorites/${site.id}`,
      favorite ? 'DELETE' : 'PUT',
      {},
      favorite ? '已取消收藏' : '已添加到我的收藏',
    )
  const pin = () => {
    if (!pinned && data.shortcuts.length >= 16) {
      notify('最多保留 16 个快捷网址，请先移除一个', true)
      open({ kind: 'shortcuts' })
      return
    }
    const ids = pinned ? data.shortcuts.filter((id) => id !== site.id) : [...data.shortcuts, site.id]
    return save('shortcuts', 'PUT', { ids }, pinned ? '已移出快捷访问' : '已添加到快捷访问')
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(site.url)
      notify('网址已复制')
    } catch {
      notify('复制失败，请检查浏览器剪贴板权限', true)
    }
  }
  const remove = () =>
    open({
      kind: 'confirm',
      title: '删除网址',
      label: '删除',
      detail: `确定删除「${site.name}」吗？${site.personal ? '你的收藏和相关访问记录也将移除。' : '所有成员都将无法再从导航打开它，相关收藏和访问记录也会一并移除。'}`,
      action: () => save(`links/${site.id}`, 'DELETE', {}, '网址已删除'),
    })
  return { visit, toggleFavorite, pin, copy, remove, favorite, pinned }
}

function SiteCard({ site, recent = false }: { site: Site; recent?: boolean }) {
  const { prefs, data, open, save, isAdmin } = useApp()
  const { favorite, pinned, toggleFavorite, pin, copy, visit, remove } = useSiteActions(site)
  const record = recent && data.visits.find((v) => v.link === site.id)
  const edit = isAdmin || !!site.personal
  const detail = site.description || host(site.url)
  const favoriteLabel = (favorite ? '取消收藏 ' : '收藏 ') + site.name
  return (
    <article className="site-card">
      <a
        className="site-main"
        href={site.url}
        target={prefs.newTab ? '_blank' : '_self'}
        rel="noreferrer noopener"
        onClick={visit}
        onAuxClick={(e) => {
          if (e.button === 1) visit()
        }}
        title={`${site.name}\n${detail}\n${site.url}`}
      >
        <SiteIcon site={site} size={39} />
        <div className="site-copy">
          <strong>{site.name}</strong>
          <p>{record ? `${relativeTime(record.lastAt)} · 访问 ${record.count} 次` : detail}</p>
        </div>
        <span className="card-host">{host(site.url)}</span>
      </a>
      <IconButton
        title={favoriteLabel}
        aria-pressed={favorite}
        className={`favorite-btn ${favorite ? 'starred' : ''}`}
        onClick={toggleFavorite}
      >
        <Star size={16} fill={favorite ? 'currentColor' : 'none'} />
      </IconButton>
      <Dropdown
        label={`${site.name} 更多操作`}
        className="icon-btn site-more"
        panelClass="site-menu"
        trigger={<Ellipsis size={18} />}
      >
        {(close) => (
          <>
            <button
              onClick={() => {
                close()
                void pin()
              }}
            >
              {pinned ? <PinOff size={16} /> : <Pin size={16} />}
              {pinned ? '移出快捷访问' : '添加到快捷访问'}
            </button>
            <button
              onClick={() => {
                close()
                void copy()
              }}
            >
              <Copy size={16} />
              复制网址
            </button>
            {edit && (
              <button
                onClick={() => {
                  close()
                  open({ kind: 'link', site })
                }}
              >
                <PencilLine size={16} />
                编辑网址
              </button>
            )}
            {recent && (
              <button
                onClick={() => {
                  close()
                  void save(`visits/${site.id}`, 'DELETE', {}, '已移除访问记录')
                }}
              >
                <X size={16} />
                移除访问记录
              </button>
            )}
            {edit && !recent && (
              <>
                <div className="menu-line" />
                <button
                  className="danger-text"
                  onClick={() => {
                    close()
                    remove()
                  }}
                >
                  <Trash2 size={16} />
                  删除网址
                </button>
              </>
            )}
          </>
        )}
      </Dropdown>
    </article>
  )
}

function SiteGrid({ items, recent = false }: { items: Site[]; recent?: boolean }) {
  const { prefs } = useApp()
  return (
    <div className={`sites-grid ${prefs.layout === 'list' ? 'list-view' : ''}`}>
      {items.map((site) => (
        <SiteCard site={site} key={site.id} recent={recent} />
      ))}
    </div>
  )
}

function QuickLink({ site }: { site: Site }) {
  const { prefs } = useApp()
  const { visit } = useSiteActions(site)
  return (
    <a
      className="quick-card"
      href={site.url}
      rel="noreferrer noopener"
      title={`${site.name}\n${site.url}`}
      target={prefs.newTab ? '_blank' : '_self'}
      onClick={visit}
      onAuxClick={(e) => {
        if (e.button === 1) visit()
      }}
    >
      <span className="app-tile" data-logo={site.logo}>
        <SiteIcon site={site} size={36} />
      </span>
      <span className="quick-title">{site.name}</span>
    </a>
  )
}

function Shortcuts() {
  const { data, sites, open } = useApp()
  const edit = () => open({ kind: 'shortcuts' })
  const count = data.shortcuts.length
  const showTopAdd = count > 0 && count < 16 && count % 4 === 0
  return (
    <section className="home-section shortcuts" aria-label="快捷访问">
      <div className="row-head">
        <h2>快捷访问</h2>
        <div className="quick-tools">
          {showTopAdd && (
            <button
              type="button"
              className={`text-button ${count % 8 ? 'small-add' : ''}`}
              onClick={edit}
              aria-label="添加快捷访问"
            >
              <Plus size={15} />
              添加
            </button>
          )}
          <button type="button" className="text-button" onClick={edit}>
            <PencilLine size={15} />
            编辑
          </button>
        </div>
      </div>
      <div className={`quick-grid ${count < 6 ? 'quick-compact' : ''}`}>
        {byIds(data.shortcuts, sites).map((site) => (
          <QuickLink key={site.id} site={site} />
        ))}
        {count < 16 && (!count || count % 8 !== 0) && (
          <button
            className={`quick-card quick-add ${showTopAdd ? 'desktop-add' : ''}`}
            type="button"
            aria-label="添加快捷访问"
            onClick={edit}
          >
            <span className="app-tile quick-plus">
              <Plus size={26} />
            </span>
            <span className="quick-title">添加</span>
          </button>
        )}
      </div>
    </section>
  )
}

type NavigationProps = {collapsed: boolean; toggle: () => void}

function Catalog({ collapsed, toggle, children }: NavigationProps & { children: ReactNode }) {
  const { data, page } = useApp()
  return (
    <div className="catalog">
      <aside className="category-rail" aria-label="应用分类">
        <div className="row-head">
          <h2>应用分类</h2>
          <IconButton title={collapsed ? '展开侧边栏' : '折叠侧边栏'} onClick={toggle}
            aria-expanded={!collapsed}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </IconButton>
        </div>
        <nav className="nav-scroll" aria-label="浏览应用">
          <a href="#/home" title="全部应用" aria-label="全部应用"
            aria-current={page === 'home' ? 'page' : undefined}>
            <LayoutGrid size={18}/><span>全部应用</span>
          </a>
          <div className="categories">
            {data.categories.map((cat) => (
              <a key={cat.id} href={`#/category/${cat.id}`} title={cat.name} aria-label={cat.name}
                aria-current={page === `category/${cat.id}` ? 'page' : undefined}>
                <SymbolIcon icon={cat.icon} size={18} /><span>{cat.name}</span>
              </a>
            ))}
          </div>
        </nav>
      </aside>
      <div className="catalog-content">{children}</div>
    </div>
  )
}

export function Home(nav: NavigationProps) {
  const { data, prefs } = useApp()
  const pinned = new Set(prefs.showShortcuts ? data.shortcuts : [])
  return (
    <div className="home-page">
      <Hero />
      {prefs.showShortcuts && <Shortcuts />}
      <Catalog {...nav}>
        {data.categories.map((cat) => {
          const links = data.links.filter((site) => site.category === cat.id)
          const preview = links.filter((site) => !pinned.has(site.id)).slice(0, 4)
          if (!preview.length) return null
          return (
            <section className="home-section" key={cat.id}>
              <div className="row-head">
                <h2>
                  <span className="truncate">{cat.name}</span>
                  <span className="count">{links.length}</span>
                </h2>
                <div className="preview-tools">
                  {cat.id === 'ai' && <>
                    <a href="#/category/ai-global">海外 AI</a>
                    <a href="#/category/ai-cn">国内 AI</a>
                  </>}
                  <a className="text-button" href={`#/category/${cat.id}`} aria-label={`查看全部${cat.name}`}>
                    查看全部
                    <ChevronRight size={14} />
                  </a>
                </div>
              </div>
              <SiteGrid items={preview} />
            </section>
          )
        })}
        {!data.links.length && <Empty title="还没有网址" detail="点击右上角的添加网址，创建第一个工作入口。" />}
      </Catalog>
    </div>
  )
}

function decode(input: string) {
  try {
    return decodeURIComponent(input)
  } catch {
    return input
  }
}
export function Collection(nav: NavigationProps) {
  const { page } = useApp()
  return page.startsWith('category/')
    ? <Catalog {...nav}><CollectionBody /></Catalog>
    : <CollectionBody />
}
function CollectionBody() {
  const { data, sites, page, prefs, setPrefs, open, save } = useApp()
  const regionalAi = page === 'category/ai-global' || page === 'category/ai-cn'
  const aiRegion = page === 'category/ai-cn' ? 'cn' : page === 'category/ai-global' ? 'global' : ''
  const category = data.categories.find((c) => `category/${c.id}` === page)
    || (regionalAi ? data.categories.find((c) => c.id === 'ai') : undefined)
  const recent = page === 'recent'
  const favorite = page === 'favorites'
  const search = page.startsWith('search/')
  const [query, filter] = useState(search ? decode(page.slice(7)) : '')
  const [sort, setSort] = useState('default')
  if (!category && !recent && !favorite && !search)
    return (
      <Empty
        title="找不到这个分类"
        action={
          <button className="btn primary" onClick={() => go('home')}>
            返回首页
          </button>
        }
      />
    )
  const title = regionalAi ? (aiRegion === 'cn' ? '国内 AI' : '海外 AI')
    : category?.name || (recent ? '最近访问' : favorite ? '我的收藏' : '搜索结果')
  const Icon = recent ? Clock3 : favorite ? Star : Search
  const items = category
    ? data.links.filter((s) => {
        if (s.category !== category.id) return false
        if (!regionalAi) return true
        let domain = ''
        try { domain = new URL(s.url).hostname.toLowerCase() } catch { return false }
        const domestic = /(?:^|\.)((deepseek|kimi|qianwen|doubao)\.com|yuanbao\.tencent\.com)$/.test(domain)
        return aiRegion === 'cn' ? domestic : !domestic
      })
    : favorite
      ? byIds(data.favorites, sites)
      : recent
        ? byIds(
            data.visits.map((v) => v.link),
            sites,
          )
        : data.links
  const filtered = [...findSites(items, query, data.categories)]
  if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  if (sort === 'created') filtered.sort((a, b) => b.created - a.created)
  if (sort === 'visits') {
    const counts = new Map(data.visits.map((v) => [v.link, v.count]))
    filtered.sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0))
  }
  return (
    <div className="collection">
      <header className="page-heading">
        <h1>
          {category ? <SymbolIcon icon={category.icon} size={24} /> : <Icon size={24} />}
          {title}
          <span className="count">{filtered.length}</span>
        </h1>
        {recent && items.length > 0 && (
          <button
            className="text-button danger-text"
            onClick={() =>
              open({
                kind: 'confirm',
                title: '清空访问记录',
                label: '清空',
                detail: '将清空当前账号的全部访问记录。网址、快捷访问和收藏都会保留。',
                action: () => save('visits', 'DELETE', {}, '已清空访问记录'),
              })
            }
          >
            <Trash2 size={15} />
            清空记录
          </button>
        )}
      </header>
      <div className="toolbar">
        <TextFilter
          value={query}
          onChange={filter}
          placeholder={search ? '搜索所有应用、网址或关键词' : '搜索当前列表'}
        />
        <div className="spacer" />
        <Select
          label="排序方式"
          value={sort}
          onChange={setSort}
          choices={[
            ['default', recent ? '最近访问' : favorite ? '最近收藏' : '默认排序'],
            ['name', '按名称排序'],
            ['created', '最新添加'],
            ['visits', '访问次数'],
          ]}
        />
        <div className="view-switch">
          <IconButton
            title="网格视图"
            aria-pressed={prefs.layout === 'grid'}
            onClick={() => setPrefs({ layout: 'grid' })}
          >
            <Grid2X2 size={17} />
          </IconButton>
          <IconButton
            title="列表视图"
            aria-pressed={prefs.layout === 'list'}
            onClick={() => setPrefs({ layout: 'list' })}
          >
            <LayoutList size={18} />
          </IconButton>
        </div>
      </div>
      {filtered.length > 0 ? (
        <SiteGrid items={filtered} recent={recent} />
      ) : (
        <Empty
          icon={Icon}
          title={
            query
              ? '未找到匹配的应用'
              : recent
                ? '还没有访问记录'
                : favorite
                  ? '还没有收藏'
                  : '这个分类暂时为空'
          }
          detail={
            query
              ? '请尝试其他关键词或清空搜索'
              : favorite
                ? '点击应用卡片上的星标，即可在这里快速找到它。'
                : recent
                  ? '从导航打开过的应用将出现在这里。'
                  : undefined
          }
          action={
            query ? (
              <button className="btn" onClick={() => filter('')}>
                清空搜索
              </button>
            ) : category ? (
              <button className="btn primary" onClick={() => open({ kind: 'link', category: category.id })}>
                <Plus size={16} />
                添加网址
              </button>
            ) : (
              <a className="btn primary" href="#/home">
                浏览应用
              </a>
            )
          }
        />
      )}
    </div>
  )
}
