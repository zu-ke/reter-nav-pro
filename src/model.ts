import { createContext, useContext } from 'react'
import type { SiteBrand } from './brand'

export type Category = { id: string; name: string; icon: string; position: number }
export type Site = {
  id: string
  category: string
  name: string
  url: string
  description: string
  logo: string | null
  keywords: string
  color: string
  created: number
  personal: number
}
export type Notice = { id: string; title: string; body: string; created: number; seen: number }
export type Member = {
  id: string
  name: string
  avatar: string
  username: string | null
  role: 'admin' | 'member'
  enabled: number
  created: number
}
export type Engine = 'local' | 'bing' | 'baidu' | 'google'
export type Settings = {
  theme: 'light' | 'dark' | 'system'
  layout: 'grid' | 'list'
  engine: Engine
  newTab: boolean
  showShortcuts: boolean
}
export type Visit = { link: string; lastAt: number; count: number }
export type Data = {
  needsSetup?: boolean
  brand: SiteBrand
  workspace: string
  profile: Omit<Member, 'enabled' | 'created'> & { prefs: Settings }
  categories: Category[]
  links: Site[]
  notices: Notice[]
  favorites: string[]
  shortcuts: string[]
  visits: Visit[]
  members?: Member[]
  configRevisions?: { brand: string; ai: string }
  aiConfig?: { baseUrl: string; model: string; hasKey: boolean; keyHint: string; vision: boolean }
  audit?: { id: number; actor: string; action: string; detail: string; created: number }[]
  message?: string
}
export type DialogState =
  | { kind: 'link'; site?: Site; category?: string; personal?: boolean; shortcutDraft?: string[] }
  | { kind: 'category'; category?: Category }
  | { kind: 'credentials'; action: 'setup' | 'member' | 'password' | 'reset'; member?: Member }
  | {
      kind: 'confirm'
      title: string
      detail: string
      action: () => Promise<Data | null>
      label?: string
      safe?: boolean
    }
  | { kind: 'shortcuts'; ids?: string[] }
  | { kind: 'search' | 'ai' | 'publish' | 'import' | 'notices' }
export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'
export type Save = (path: string, method: Method, data?: object, success?: string) => Promise<Data | null>
export interface AppStore {
  data: Data
  page: string
  isAdmin: boolean
  dark: boolean
  sites: Map<string, Site>
  save: Save
  prefs: Settings
  setPrefs: (prefs: Partial<Settings>, message?: string) => Promise<Data | null>
  notify: (message: string, warn?: boolean) => void
  open: (dialog: DialogState | null) => void
  dismiss: () => void
  logout: () => void
  search: () => void
}

export const Store = createContext<AppStore | null>(null)
export function useApp() {
  const store = useContext(Store)
  if (!store) throw new Error('工作台尚未加载')
  return store
}
export function go(path: string) {
  window.location.hash = `/${path}`
  window.scrollTo({ top: 0, behavior: 'instant' })
}
export function byIds(ids: string[], sites: Map<string, Site>) {
  return ids.map((id) => sites.get(id)).filter((item): item is Site => !!item)
}
export function host(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}
export function formatTime(ms: number, dateOnly = false) {
  const date = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  return dateOnly ? day : `${day} ${two(date.getHours())}:${two(date.getMinutes())}`
}
export function relativeTime(ms: number) {
  const delta = Math.max(0, Date.now() - ms)
  if (delta < 60_000) return '刚刚'
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`
  return formatTime(ms)
}
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
export function findSites(links: Site[], query: string, categories: Category[] = []) {
  if (!query.trim()) return links
  const parts = query.trim().split(/\s+/).map(clean).filter(Boolean)
  const cats = new Map(categories.map((c) => [c.id, clean(c.name)]))
  const matches: { site: Site; score: number }[] = []
  for (const site of links) {
    const name = clean(site.name)
    const url = clean(site.url.replace(/^https?:\/\//, ''))
    const keywords = clean(site.keywords)
    let score = 0
    for (const part of parts) {
      if (name === part) score += 100
      else if (name.startsWith(part)) score += 40
      else if (name.includes(part)) score += 32
      else if (keywords.includes(part)) score += 22
      else if (url.includes(part)) score += 16
      else if (clean(site.description).includes(part)) score += 8
      else if (cats.get(site.category)?.includes(part)) score += 2
      else {
        score = -1
        break
      }
    }
    if (score >= 0) matches.push({ site, score })
  }
  return matches.sort((a, b) => b.score - a.score).map((match) => match.site)
}
export const engines: Record<Engine, { name: string; src: string; prefix: string }> = {
  local: { name: '站内', src: '/sail.svg', prefix: '' },
  baidu: { name: '百度', src: '/logos/baidu.svg', prefix: 'https://www.baidu.com/s?wd=' },
  bing: { name: '必应', src: '/logos/bing.svg', prefix: 'https://cn.bing.com/search?q=' },
  google: { name: 'Google', src: '/logos/google-icon.svg', prefix: 'https://www.google.com/search?q=' },
}
export const managerTabs = [
  ['links', '网址管理'],
  ['categories', '分类管理'],
  ['brand', '站点品牌'],
  ['ai', 'AI 服务'],
  ['notices', '公告管理'],
  ['audit', '操作记录'],
  ['preferences', '偏好设置'],
]
export const isMac = /mac|iphone|ipad/i.test(navigator.platform)
export const keyHint = isMac ? '⌘ K' : 'Ctrl K'
export async function api(path: string, method: Method = 'GET', body?: object) {
  const response = await fetch('/api/' + path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method !== 'GET' ? JSON.stringify(body || {}) : undefined,
    keepalive: path.startsWith('visits/'),
  })
  const json = await response.json()
  if (!response.ok) throw new ApiError(json.error || '请求失败', response.status)
  return json as Data
}
export class ApiError extends Error {
  status: number
  constructor(message: string, code: number) {
    super(message)
    this.status = code
  }
}
