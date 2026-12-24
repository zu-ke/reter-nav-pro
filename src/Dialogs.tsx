import { useState, type FormEvent } from 'react'
import {
  AlertCircle,
  Bell,
  Check,
  CheckCheck,
  FileJson,
  Globe,
  KeyRound,
  LockKeyhole,
  Plus,
  Upload,
} from 'lucide-react'
import { useApp, type Category, type DialogState, keyHint, formatTime } from './model'
import { Actions, categoryIcons, Empty, Modal, Select, SiteIcon } from './ui'
import { SearchDialog } from './Search'
import { Assistant } from './Assistant'
import { EditShortcuts } from './Shortcuts'

type Props<T> = Extract<DialogState, { kind: T }>

function LinkForm({ site, category, personal, shortcutDraft }: Props<'link'>) {
  const { data, sites, save, open, isAdmin } = useApp()
  const [name, setName] = useState(site?.name || '')
  const [url, setUrl] = useState(site?.url || '')
  const [description, setDescription] = useState(site?.description || '')
  const [keywords, setKeywords] = useState(site?.keywords || '')
  const [color, setColor] = useState(site?.color || 'violet')
  const [cat, setCat] = useState(site?.category || category || data.categories[0].id)
  const [mine, privateOnly] = useState(!isAdmin || (site ? !!site.personal : !!personal))
  const [pending, setPending] = useState(false)
  const domain = url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase()
  const logo =
    data.links.find((item) => item.logo && new URL(item.url).hostname.replace(/^www\./, '') === domain)
      ?.logo || null
  const choices = [
    ['violet', '紫罗兰'],
    ['blue', '天蓝'],
    ['green', '青绿'],
    ['orange', '橙色'],
    ['red', '红色'],
    ['pink', '粉色'],
    ['slate', '灰色'],
  ]
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (pending) return
    setPending(true)
    const result = await save(
      site ? `links/${site.id}` : 'links',
      site ? 'PUT' : 'POST',
      { name, url, category: cat, description, keywords, color, personal: mine },
      site ? '网址已更新' : shortcutDraft ? '网址已添加，请保存快捷访问' : '网址已添加',
    )
    if (result && shortcutDraft) {
      const newLink = result.links.find(
        (s) => !sites.has(s.id) && s.name === name.trim() && s.category === cat,
      )
      open({ kind: 'shortcuts', ids: newLink ? [...shortcutDraft, newLink.id] : shortcutDraft })
    } else if (result) open(null)
    setPending(false)
  }
  return (
    <Modal title={site ? '编辑网址' : '添加网址'}>
      <form onSubmit={submit}>
        <div className="modal-body form-stack">
          <div className="scope-picker" aria-label="可见范围">
            {isAdmin && (!site || !mine) && (
              <button type="button" aria-pressed={!mine} onClick={() => privateOnly(false)}>
                <Globe size={17} />
                公共网址
              </button>
            )}
            {(!site || mine) && (
              <button type="button" aria-pressed={mine} onClick={() => privateOnly(true)}>
                <LockKeyhole size={16} />
                个人网址
              </button>
            )}
          </div>
          <p className="form-note">
            {mine ? '仅自己可见，保存在个人工作空间。' : '所有成员可见，只有管理员可以编辑。'}
          </p>
          <div className="form-split">
            <label className="field">
              <span>
                名称 <b>*</b>
              </span>
              <input
                data-autofocus
                required
                placeholder="例如：内部知识库"
                maxLength={48}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="field">
              <span>
                所属分类 <b>*</b>
              </span>
              <Select
                label="所属分类"
                choices={data.categories.map((c) => [c.id, c.name])}
                value={cat}
                onChange={setCat}
              />
            </div>
          </div>
          <label className="field">
            <span>
              网址 <b>*</b>
            </span>
            <input
              type="text"
              inputMode="url"
              required
              maxLength={2048}
              placeholder="https://example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="field">
            <span>简介</span>
            <input
              placeholder="简单描述用途，便于查找"
              maxLength={120}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="field">
            <span>搜索关键词</span>
            <input
              placeholder="多个关键词用空格分隔"
              maxLength={120}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
            />
          </label>
          <div className="field">
            <span>应用图标</span>
            <div className="icon-setup">
              <SiteIcon site={{ name, logo, color }} size={35} />
              {logo ? (
                <small>已匹配内置应用图标</small>
              ) : (
                <div className="color-options">
                  {choices.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      title={label}
                      aria-label={`图标颜色 ${label}`}
                      className={`color-${id}`}
                      aria-pressed={color === id}
                      onClick={() => setColor(id)}
                    >
                      {color === id && <Check size={14} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
        <Actions label={site ? '保存修改' : '确认添加'} pending={pending} />
      </form>
    </Modal>
  )
}

function CategoryForm({ category }: { category?: Category }) {
  const { open, save } = useApp()
  const [name, setName] = useState(category?.name || '')
  const [icon, setIcon] = useState(category?.icon || 'folder')
  const [pending, setPending] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setPending(true)
    if (
      await save(
        category ? `categories/${category.id}` : 'categories',
        category ? 'PUT' : 'POST',
        { name, icon },
        category ? '分类已更新' : '分类已添加',
      )
    )
      open(null)
    setPending(false)
  }
  const titles = [
    '办公',
    '智能',
    '设计',
    '开发',
    '云端',
    '数据',
    '学习',
    '工具',
    '文件夹',
    '地球',
    '图层',
    '团队',
    '视频',
    '企业',
    '喜爱',
    '旗帜',
  ]
  return (
    <Modal title={category ? '编辑分类' : '添加分类'}>
      <form onSubmit={submit}>
        <div className="modal-body form-stack">
          <label className="field">
            <span>
              分类名称 <b>*</b>
            </span>
            <input
              data-autofocus
              value={name}
              required
              maxLength={16}
              placeholder="例如：内部系统"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="field">
            <span>分类图标</span>
            <div className="category-icon-options">
              {Object.entries(categoryIcons).map(([id, Icon], index) => (
                <button
                  type="button"
                  key={id}
                  title={titles[index]}
                  aria-label={titles[index]}
                  aria-pressed={icon === id}
                  onClick={() => setIcon(id)}
                >
                  <Icon size={20} />
                </button>
              ))}
            </div>
          </div>
        </div>
        <Actions pending={pending} />
      </form>
    </Modal>
  )
}

function Confirm({ title, detail, action, label, safe }: Props<'confirm'>) {
  const { open } = useApp()
  const [pending, setPending] = useState(false)
  async function submit() {
    setPending(true)
    if (await action()) open(null)
    setPending(false)
  }
  return (
    <Modal title={title} compact>
      <div className="modal-body">
        <p className="confirm-detail">{detail}</p>
      </div>
      <Actions pending={pending} danger={!safe} label={label || '确认'} onSubmit={submit} />
    </Modal>
  )
}

function Credentials({ action, member }: Props<'credentials'>) {
  const { open, save, notify } = useApp()
  const [pending, setPending] = useState(false)
  const title = { setup: '启用账号登录', member: '添加成员', password: '修改密码', reset: '重置成员密码' }[
    action
  ]
  const desc = {
    setup: '设置本地管理员账号后，所有人都需要登录才能打开工作空间。请妥善保管账号和密码。',
    member: '成员可使用公共网址，独立管理自己的网址、收藏和访问记录。',
    password: '修改后，其他设备上的登录状态将失效。',
    reset: `重置「${member?.name}」的密码后，该成员需要重新登录。`,
  }[action]
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    if (data.password !== data.repeat) {
      notify('两次输入的密码不一致', true)
      return
    }
    delete data.repeat
    setPending(true)
    const path = { setup: 'setup', member: 'members', reset: `members/${member?.id}`, password: 'password' }[
      action
    ]
    if (
      await save(
        path,
        action === 'setup' || action === 'member' ? 'POST' : 'PUT',
        data,
        action === 'setup' ? '已启用账号登录' : action === 'member' ? '成员已添加' : '密码已更新',
      )
    )
      open(null)
    setPending(false)
  }
  return (
    <Modal title={title} description={desc} compact>
      <form onSubmit={submit}>
        <div className="modal-body form-stack">
          {action === 'member' && (
            <label className="field">
              <span>成员姓名</span>
              <input name="name" data-autofocus required maxLength={16} placeholder="成员显示名称" />
            </label>
          )}
          {(action === 'setup' || action === 'member') && (
            <label className="field">
              <span>登录账号</span>
              <input
                name="username"
                required
                data-autofocus
                minLength={3}
                maxLength={32}
                placeholder="3–32 位字母、数字或 . _ -"
                autoComplete="username"
              />
            </label>
          )}
          {action === 'password' && (
            <label className="field">
              <span>当前密码</span>
              <input name="current" type="password" data-autofocus required autoComplete="current-password" />
            </label>
          )}
          <label className="field">
            <span>{action === 'member' ? '初始密码' : '新密码'}</span>
            <input
              name="password"
              required
              type="password"
              minLength={8}
              maxLength={128}
              placeholder="至少 8 位"
              autoComplete="new-password"
            />
          </label>
          <label className="field">
            <span>确认密码</span>
            <input
              name="repeat"
              required
              type="password"
              minLength={8}
              maxLength={128}
              placeholder="再次输入密码"
              autoComplete="new-password"
            />
          </label>
        </div>
        <Actions label={action === 'setup' ? '确认启用' : '确认'} pending={pending} />
      </form>
    </Modal>
  )
}

function Messages() {
  const { data, open, save, isAdmin } = useApp()
  const unread = data.notices.filter((n) => !n.seen)
  return (
    <Modal title="消息通知" className="inbox">
      <div className="modal-body">
        <div className="inbox-toolbar">
          <span>企业公告 · {unread.length} 条未读</span>
          <button
            type="button"
            className="text-button"
            disabled={!unread.length}
            onClick={() => save('reads', 'PUT', {}, '已全部标记为已读')}
          >
            <CheckCheck size={16} />
            全部已读
          </button>
        </div>
        {data.notices.map((n) => (
          <article key={n.id} className={`message ${n.seen ? '' : 'unread'}`}>
            <h3>
              {!n.seen && <span />}
              {n.title}
            </h3>
            <p>{n.body}</p>
            <div>
              <time>{formatTime(n.created)}</time>
              {!n.seen && (
                <button type="button" className="text-button" onClick={() => save(`reads/${n.id}`, 'PUT')}>
                  标为已读
                </button>
              )}
            </div>
          </article>
        ))}
        {!data.notices.length && <Empty icon={Bell} title="暂无公告" />}
      </div>
      {isAdmin && (
        <footer className="actions">
          <button type="button" className="btn primary" onClick={() => open({ kind: 'publish' })}>
            <Plus size={15} />
            发布公告
          </button>
        </footer>
      )}
    </Modal>
  )
}

function Publish() {
  const { open, save } = useApp()
  const [pending, setPending] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const item = Object.fromEntries(new FormData(e.currentTarget))
    setPending(true)
    if (await save('notices', 'POST', item, '已发布企业公告')) open(null)
    setPending(false)
  }
  return (
    <Modal title="发布企业公告" description="公告将在工作空间内对所有成员可见。">
      <form onSubmit={submit}>
        <div className="modal-body form-stack">
          <label className="field">
            <span>公告标题</span>
            <input name="title" placeholder="输入公告标题" data-autofocus required maxLength={40} />
          </label>
          <label className="field">
            <span>公告内容</span>
            <textarea rows={6} name="body" placeholder="输入公告内容" required maxLength={600} />
          </label>
        </div>
        <Actions label="发布公告" pending={pending} />
      </form>
    </Modal>
  )
}

function ImportLinks() {
  const { save, open, data } = useApp()
  const [rows, setRows] = useState<unknown[]>([])
  const [filename, file] = useState('')
  const [error, warn] = useState('')
  const [pending, setPending] = useState(false)
  async function select(f?: File) {
    if (!f) return
    file(f.name)
    warn('')
    setRows([])
    if (f.size > 2_000_000) {
      warn('文件过大，每次导入不能超过 2 MB')
      return
    }
    try {
      const parsed = JSON.parse((await f.text()).replace(/^\uFEFF/, ''))
      const links = Array.isArray(parsed) ? parsed : parsed.links
      if (!Array.isArray(links) || !links.length || links.length > 500) throw new Error()
      setRows(links)
    } catch {
      warn('无法解析文件，请使用包含 1–500 条网址的 JSON 文件。')
    }
  }
  async function submit() {
    setPending(true)
    if (await save('import', 'POST', { links: rows })) open(null)
    setPending(false)
  }
  return (
    <Modal title="导入公共网址" description="使用本站导出的 JSON 文件，或按以下格式整理数据。">
      <div className="modal-body form-stack">
        <pre className="sample">
          {JSON.stringify(
            [
              {
                name: '示例网址',
                url: 'https://example.com',
                category: data.categories[0].name,
                description: '网址简介',
              },
            ],
            null,
            2,
          )}
        </pre>
        <label className="file-drop">
          {filename ? <FileJson size={24} /> : <Upload size={24} />}
          <span>{filename || '选择 JSON 文件'}</span>
          <input type="file" accept=".json,application/json" onChange={(e) => select(e.target.files?.[0])} />
        </label>
        {error && (
          <p className="form-error">
            <AlertCircle size={16} />
            {error}
          </p>
        )}
        <p className="form-note">
          同网址的公共入口会跳过，新分类将自动创建。如果任何一条数据有误，整批导入会撤销。
        </p>
      </div>
      <Actions
        label={rows.length ? `导入 ${rows.length} 条` : '确认导入'}
        disabled={!rows.length}
        pending={pending}
        onSubmit={submit}
      />
    </Modal>
  )
}

function Help() {
  return (
    <Modal title="使用帮助" description="星舟导航 · 企业工作台">
      <div className="modal-body help-body">
        <h3>键盘快捷键</h3>
        {[
          [keyHint, '搜索应用或网址'],
          ['↑ / ↓', '选择搜索结果'],
          ['Enter', '打开选中项或查看全部结果'],
          ['Esc', '关闭当前窗口'],
          ['?', '查看帮助'],
        ].map(([key, text]) => (
          <div className="shortcut-key" key={key}>
            {text}
            <kbd>{key}</kbd>
          </div>
        ))}
        <h3>整理自己的工作台</h3>
        <p>
          点击星标收藏网址。打开应用旁的「···」可将它加入快捷访问，也可以点击快捷访问右侧的「编辑」来拖动排序。
        </p>
        <h3>
          <KeyRound size={16} />
          访问与隐私
        </h3>
        <p>
          公共网址对工作空间的所有成员可见。个人网址、收藏和访问记录按账号独立保存。打开外部网站可能需要单独登录。
        </p>
      </div>
    </Modal>
  )
}
export function Dialogs({ dialog }: { dialog: DialogState }) {
  switch (dialog.kind) {
    case 'link':
      return <LinkForm {...dialog} />
    case 'category':
      return <CategoryForm {...dialog} />
    case 'confirm':
      return <Confirm {...dialog} />
    case 'credentials':
      return <Credentials {...dialog} />
    case 'search':
      return <SearchDialog />
    case 'ai':
      return <Assistant />
    case 'shortcuts':
      return <EditShortcuts initial={dialog.ids} />
    case 'help':
      return <Help />
    case 'publish':
      return <Publish />
    case 'notices':
      return <Messages />
    case 'import':
      return <ImportLinks />
  }
}
