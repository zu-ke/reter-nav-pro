import {
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type ButtonHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import {
  BookOpen,
  BriefcaseBusiness,
  Building2,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  Cloud,
  CodeXml,
  Flag,
  Folder,
  Globe,
  Heart,
  Layers3,
  Palette,
  Sparkles,
  UsersRound,
  Video,
  Wrench,
  X,
  type LucideIcon,
  LoaderCircle,
  Search,
  CircleAlert,
} from 'lucide-react'
import { Store, useApp, type Site } from './model'
import { defaultBrand, updateIcon, type SiteBrand } from './brand'

export const categoryIcons: Record<string, LucideIcon> = {
  briefcase: BriefcaseBusiness,
  sparkles: Sparkles,
  palette: Palette,
  code: CodeXml,
  cloud: Cloud,
  chart: ChartNoAxesCombined,
  book: BookOpen,
  wrench: Wrench,
  folder: Folder,
  globe: Globe,
  layers: Layers3,
  users: UsersRound,
  video: Video,
  building: Building2,
  heart: Heart,
  flag: Flag,
}

export function SymbolIcon({ icon, size = 20 }: { icon: string; size?: number }) {
  const Icon = categoryIcons[icon] || Folder
  return <Icon size={size} />
}
export function Brand() {
  const site = useContext(Store)?.data.brand
  const [publicBrand, setPublicBrand] = useState(defaultBrand)
  const brand = site ?? publicBrand
  const isPublic = !site
  useEffect(() => {
    if (!isPublic) return
    let controller: AbortController | undefined
    async function refresh() {
      if (document.hidden) return
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      try {
        const response = await fetch('/api/brand', { signal, cache: 'no-store' })
        if (!response.ok) return
        const next = await response.json() as SiteBrand
        if (!signal.aborted) setPublicBrand(next)
      } catch { /* Keep the last available brand if the local service is unavailable. */ }
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      controller?.abort()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [isPublic])
  useEffect(() => {
    updateIcon(brand)
    if (isPublic) document.title = brand.title
  }, [isPublic, brand.title, brand.logo, brand.favicon])
  return (
    <a className="brand" href="#/home" aria-label={`${brand.title}首页`} title={brand.title}>
      <img src={brand.logo || '/sail.svg'} width="36" height="36" alt="" />
      <span>{brand.title}</span>
    </a>
  )
}
export function Avatar({ user, size = 34 }: { user: { avatar: string; name: string }; size?: number }) {
  const { avatar, name } = user
  if (['pilot', 'astronaut'].includes(avatar))
    return <img className="avatar" width={size} height={size} src={`/${avatar}.svg`} alt="" />
  return (
    <span
      aria-hidden="true"
      className={`avatar monogram color-${avatar}`}
      style={{ width: size, height: size, fontSize: size * 0.46 }}
    >
      {Array.from(name.trim())[0] || '星'}
    </span>
  )
}
export function SiteIcon({
  site,
  size = 38,
}: {
  site: Pick<Site, 'logo' | 'name' | 'color'>
  size?: number
}) {
  const [failed, setFailed] = useState('')
  return (
    <span
      aria-hidden="true"
      className={`site-icon ${site.logo && failed !== site.logo ? 'graphic' : `monogram color-${site.color}`}`}
      style={{ '--icon-size': `${size}px` } as CSSProperties}
    >
      {site.logo && failed !== site.logo ? (
        <img
          src={'/logos/' + site.logo}
          alt=""
          draggable="false"
          onError={() => setFailed(site.logo!)}
          data-logo={site.logo}
        />
      ) : (
        (Array.from(site.name.trim())[0] || '网').toUpperCase()
      )}
    </span>
  )
}
export function IconButton({
  title,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button type="button" className={`icon-btn ${className}`} title={title} aria-label={title} {...props}>
      {children}
    </button>
  )
}
export function Empty({
  icon: Icon = Search,
  title,
  detail,
  action,
}: {
  icon?: LucideIcon
  title: string
  detail?: string
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <span>
        <Icon size={30} />
      </span>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      {action}
    </div>
  )
}
export function TextFilter({
  value,
  onChange,
  placeholder = '搜索网址',
  label,
}: {
  value: string
  onChange: (s: string) => void
  placeholder?: string
  label?: string
}) {
  return (
    <div className="text-filter">
      <Search size={17} />
      <input
        aria-label={label || placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      {value && (
        <IconButton title="清空筛选" onClick={() => onChange('')}>
          <X size={15} />
        </IconButton>
      )}
    </div>
  )
}
export function Select({
  value,
  onChange,
  label,
  choices,
  className = '',
}: {
  value: string
  onChange: (s: string) => void
  label: string
  choices: [string, string][]
  className?: string
}) {
  return (
    <label className={`select ${className}`}>
      <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
        {choices.map(([val, text]) => (
          <option key={val} value={val}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown size={15} />
    </label>
  )
}
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: () => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={onChange}
    >
      <span />
    </button>
  )
}

export function Dropdown({
  label,
  trigger,
  className = '',
  panelClass = '',
  children,
  align = 'end',
}: {
  label: string
  trigger: ReactNode
  className?: string
  panelClass?: string
  children: (close: () => void) => ReactNode
  align?: 'start' | 'end'
}) {
  const [visible, show] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!visible) return
    function position() {
      const box = anchor.current?.getBoundingClientRect()
      const el = panel.current
      if (!box || !el) return
      const left = align === 'end' ? box.right - el.offsetWidth : box.left
      const top =
        box.bottom + 8 + el.offsetHeight > innerHeight - 12 && box.top > el.offsetHeight + 12
          ? box.top - el.offsetHeight - 8
          : box.bottom + 8
      el.style.left = `${Math.max(12, Math.min(innerWidth - el.offsetWidth - 12, left))}px`
      el.style.top = `${Math.max(10, Math.min(innerHeight - el.offsetHeight - 10, top))}px`
      el.style.visibility = 'visible'
    }
    function outside(e: Event) {
      if (!panel.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node))
        show(false)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        show(false)
        anchor.current?.focus()
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && panel.current?.contains(e.target as Node)) {
        const choices = [...panel.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        if (!choices.length) return
        e.preventDefault()
        const index = choices.indexOf(document.activeElement as HTMLButtonElement)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? choices.length - 1
          : (index + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
        choices[next].focus()
      }
    }
    position()
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
    }
  }, [visible, align])
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-expanded={visible}
        onClick={() => show(!visible)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            show(true)
            requestAnimationFrame(() => {
              const items = panel.current?.querySelectorAll('button')
              if (items) items[e.key === 'ArrowUp' ? items.length - 1 : 0]?.focus()
            })
          }
        }}
      >
        {trigger}
      </button>
      {visible &&
        createPortal(
          <div className={`dropdown ${panelClass}`} ref={panel} style={{ visibility: 'hidden' }}>
            {children(() => show(false))}
          </div>,
          document.body,
        )}
    </>
  )
}

export function Modal({
  title,
  description,
  toolbar,
  onEscape,
  children,
  wide = false,
  compact = false,
  className = '',
}: {
  title: string
  description?: ReactNode
  toolbar?: ReactNode
  onEscape?: () => void
  children: ReactNode
  wide?: boolean
  compact?: boolean
  className?: string
}) {
  const { dismiss, data } = useApp()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const root = document.getElementById('root')
    if (root) root.inert = true
    const first = box.current?.querySelector<HTMLElement>('[data-autofocus]') ?? box.current
    first?.focus()
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !document.querySelector('.dropdown,.dragging')) {
        e.preventDefault()
        dismiss()
      }
      if (e.key === 'Tab' && box.current) {
        const elements = [
          ...box.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea, select, a[href], [tabindex="0"]',
          ),
        ].filter((el) => el.offsetParent && el.tabIndex >= 0)
        const first = elements[0],
          last = elements.at(-1)
        if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
          e.preventDefault()
          last?.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first?.focus()
        }
      }
    }
    document.addEventListener('keydown', keyboard)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', keyboard)
      if (root) root.inert = false
      prev?.focus({ preventScroll: true })
    }
  }, [dismiss])
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="modal-heading"
        ref={box}
        onKeyDown={e => {
          if (onEscape && e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            e.preventDefault()
            onEscape()
          }
        }}
        className={`modal ${wide ? 'modal-wide' : ''} ${compact ? 'modal-compact' : ''} ${className}`}
      >
        <header className="modal-head">
          <div>
            <h2 id="modal-heading">{title}</h2>
            {description && <p>{description === '星舟导航 · 企业工作台' ? data.brand.title : description}</p>}
          </div>
          {toolbar}
          <IconButton title="关闭" onClick={dismiss}>
            <X size={20} />
          </IconButton>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  )
}
export function Actions({
  label = '保存',
  pending = false,
  danger = false,
  disabled = false,
  onSubmit,
  extra,
}: {
  label?: string
  pending?: boolean
  danger?: boolean
  disabled?: boolean
  onSubmit?: () => void
  extra?: ReactNode
}) {
  const { dismiss } = useApp()
  return (
    <footer className="actions">
      {extra && <div className="push">{extra}</div>}
      <button type="button" className="btn" onClick={dismiss}>
        取消
      </button>
      <button
        type={onSubmit ? 'button' : 'submit'}
        className={`btn ${danger ? 'btn-danger' : 'primary'}`}
        disabled={pending || disabled}
        onClick={onSubmit}
      >
        {pending && <LoaderCircle size={16} className="spin" />}
        {label}
      </button>
    </footer>
  )
}
export function Toast({ text, warn }: { text: string; warn: boolean }) {
  return createPortal(
    <div className={`toast ${warn ? 'warn' : ''}`} role="status">
      {warn ? <CircleAlert size={18} /> : <Check size={18} />}
      {text}
    </div>,
    document.body,
  )
}
