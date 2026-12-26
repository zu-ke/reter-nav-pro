import { randomBytes, randomUUID, scryptSync, createHash, timingSafeEqual } from 'node:crypto'
import { state, transaction, audit, seedShortcuts, brand, configRevision } from './database.mjs'
import { siteLogos } from './catalog.mjs'
import { seal, unseal } from './secrets.mjs'
import { capabilities, defaults, validOptions, modelInfo, serviceFamily } from './providers.mjs'

export class RequestError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
function check(valid, error, status) {
  if (!valid) throw new RequestError(error, status)
}
function text(value, field, max, optional = false) {
  if (optional && (value === undefined || value === null)) return ''
  check(typeof value === 'string' && (optional || value.trim()), `请填写${field}`)
  const result = value.trim()
  check(result.length <= max, `${field}不能超过 ${max} 个字符`)
  check(!result.includes('\0'), `${field}包含无效字符`)
  return result
}
function option(value, options) {
  check(options.includes(value), '请选择有效选项')
  return value
}
function bool(value) {
  check(typeof value === 'boolean', '选项值无效')
  return value
}
// Only permit self-contained raster data. The browser also decodes files before preview.
export function imageData(url, maxBytes) {
  const prefix = typeof url === 'string' && /^data:(image\/(?:png|jpeg|webp));base64,/.exec(url)
  check(prefix, '请选择 PNG、JPEG 或 WebP 图片，不支持外部网址和 SVG')
  const encoded = url.slice(prefix[0].length)
  const limit = `单张图片不能超过 ${maxBytes / 1024} KiB`
  check(encoded.length <= Math.ceil(maxBytes / 3) * 4, limit, 413)
  const bytes = Buffer.from(encoded, 'base64')
  check(bytes.length <= maxBytes, limit, 413)
  check(bytes.length >= 24 && bytes.toString('base64') === encoded, '图片数据不完整或编码不正确')
  const mime = prefix[1]
  const valid = mime === 'image/png'
    ? bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
    : mime === 'image/jpeg'
      ? bytes.readUInt16BE(0) === 0xffd8 && bytes[2] === 0xff && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
      : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) === bytes.length - 8 &&
        /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))
  check(valid, '图片内容与格式不符或文件已损坏')
  return { mime, bytes }
}

export function aiBaseUrl(value) {
  const raw = text(value, 'AI 服务地址', 500)
  let url
  try { url = new URL(raw) } catch { throw new RequestError('请输入有效的 AI 服务地址') }
  check(/^https:\/\//i.test(raw) && url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    !/[?#\\\s]/.test(raw), '请填写 HTTPS 标准端口的服务地址，不含账号、查询参数或片段')
  check(!/\/(?:chat\/completions|responses|messages|models)\/*$/i.test(url.pathname), '请填写基础 URL，去掉末尾的具体接口名')
  return url.href.replace(/\/+$/, '')
}

export const brandLimits = { logo: 256 * 1024, favicon: 128 * 1024 }

export function checkAIRevision(db, revision) {
  check(revision === configRevision(db, 'ai'), 'AI 服务配置已变更，请刷新后再操作', 409)
}

// Keep choices per endpoint + model. Conversations, attachments and tokens
// never belong in the settings record.
export function chatOptions(db, config, input) {
  const caps = capabilities(config)
  const key = 'chat:' + createHash('sha256').update(JSON.stringify([config.baseUrl, config.model])).digest('hex')
  const saved = JSON.parse(db.prepare('SELECT value FROM app_config WHERE key=?').get(key)?.value || '{}')
  if (!input) return {
    options: validOptions(saved.options, caps) ? saved.options : defaults,
    version: saved.version || 'initial',
  }
  checkAIRevision(db, input.revision)
  check(input.version === (saved.version || 'initial'), '对话偏好已在其他页面更新，请重新载入', 409)
  check(validOptions(input.options, caps), '此模型不支持所选对话选项')
  const next = { version: randomUUID(), options: input.options }
  db.prepare('INSERT INTO app_config (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(next))
  return next
}

// Check and advance inside the same transaction as the write. Legacy clients may omit revision.
function advanceConfig(db, key, revision) {
  check(revision === undefined || revision === configRevision(db, key),
    '设置已在其他页面更新，请载入最新设置后再修改', 409)
  db.prepare('INSERT INTO app_config (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(`${key}:revision`, randomUUID())
}

function saveBrand(db, data) {
  const title = text(data.title, '站点标题', 32)
  check(!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(data.title), '标题中请勿包含控制字符或换行')
  const next = { ...brand(db), title }
  const put = db.prepare('INSERT INTO app_config (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
  // Keep binary content out of state and other high-frequency API responses.
  for (const [key, limit] of Object.entries(brandLimits)) {
    if (data[key] === undefined) continue
    if (data[key] === null) {
      db.prepare('DELETE FROM app_config WHERE key=?').run(`brand:${key}`)
      next[key] = null
    } else {
      imageData(data[key], limit)
      put.run(`brand:${key}`, data[key])
      next[key] = `/api/brand/${key}?v=${randomUUID()}`
    }
  }
  put.run('brand', JSON.stringify(next))
  return title
}
function username(value) {
  const name = text(value, '登录账号', 32)
  check(/^[A-Za-z0-9._-]{3,32}$/.test(name), '账号应为 3–32 位字母、数字、点、横线或下划线')
  return name
}
function digest(password, salt) {
  return scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 67108864 })
}
function passwordHash(password) {
  check(
    typeof password === 'string' && password.trim().length >= 8 && password.length <= 128,
    '请输入 8–128 位密码',
  )
  const salt = randomBytes(16).toString('hex')
  return `${salt}.${digest(password, salt).toString('hex')}`
}
function matches(password, hash) {
  if (typeof password !== 'string' || password.length > 128 || !hash) return false
  const [salt, value] = hash.split('.')
  return timingSafeEqual(digest(password, salt), Buffer.from(value, 'hex'))
}
const tokenDigest = (token) => createHash('sha256').update(token).digest('hex')
function sessionToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)starship_session=([a-f0-9]+)/)?.[1] || ''
}
const sevenDays = 7 * 24 * 3600
function startSession(db, setCookie, id) {
  const token = randomBytes(32).toString('hex')
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(tokenDigest(token), id, Date.now() + sevenDays * 1000)
  setCookie(token, sevenDays)
}
export function normalizeUrl(value) {
  let url = text(value, '网址', 2048)
  check(!/[\r\n\t\\]/.test(url), '请输入有效的 HTTP 或 HTTPS 网址')
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  try {
    const parsed = new URL(url)
    if (
      !parsed.username &&
      !parsed.password &&
      parsed.hostname &&
      ['https:', 'http:'].includes(parsed.protocol) &&
      !/^https?:\/\/(?:https?|javascript|data|file|ftp|vbscript):/i.test(url) &&
      parsed.href.length <= 2048
    ) {
      return parsed.href
    }
  } catch {
    /* The same user-facing validation message covers malformed URLs. */
  }
  throw new RequestError('请输入有效的 HTTP 或 HTTPS 网址')
}
function logoFor(url) {
  return siteLogos.get(new URL(url).hostname.replace(/^www\./, '')) || null
}
const colors = ['violet', 'blue', 'green', 'orange', 'red', 'pink', 'slate']
const icons = [
  'briefcase',
  'sparkles',
  'palette',
  'code',
  'cloud',
  'chart',
  'book',
  'wrench',
  'folder',
  'globe',
  'layers',
  'users',
  'video',
  'building',
  'heart',
  'flag',
]
const avatars = ['pilot', 'astronaut', 'violet', 'blue', 'green', 'orange', 'pink']

function parseLink(data) {
  check(data && typeof data === 'object', '网址格式不正确')
  const url = normalizeUrl(data.url)
  return {
    name: text(data.name, '名称', 48),
    url,
    logo: logoFor(url),
    description: text(data.description, '简介', 120, true),
    keywords: text(data.keywords, '关键词', 120, true),
    color: option(data.color || 'violet', colors),
  }
}

function saveLink(db, data, category, owner, id) {
  const { name, url, description, logo, keywords, color } = data
  const existing = db
    .prepare('SELECT id FROM links WHERE owner IS ? AND url=? AND id!=?')
    .get(owner, url, id || '')
  check(!existing, '该网址已存在，请勿重复添加', 409)
  if (id) {
    db.prepare(
      `UPDATE links SET name=?,url=?,description=?,logo=?,keywords=?,color=?,category=? WHERE id=?`,
    ).run(name, url, description, logo, keywords, color, category, id)
  } else {
    db.prepare(
      `INSERT INTO links (id,name,url,description,logo,keywords,color,category,owner,created,position)
      VALUES (?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MIN(position),0)-1 FROM links))`,
    ).run(randomUUID(), name, url, description, logo, keywords, color, category, owner, Date.now())
  }
}
function importLinks(db, user, rows) {
  check(Array.isArray(rows) && rows.length && rows.length <= 500, '每次请导入 1–500 个公共网址')
  let imported = 0,
    skipped = 0
  for (const [i, row] of rows.entries()) {
    try {
      const link = parseLink(row)
      const name = text(row.category, '分类名称', 16)
      if (db.prepare('SELECT 1 FROM links WHERE owner IS NULL AND url=?').get(link.url)) {
        skipped++
        continue
      }
      let id = db.prepare('SELECT id FROM categories WHERE name=?').get(name)?.id
      if (!id) {
        id = randomUUID()
        db.prepare(
          `INSERT INTO categories VALUES (?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM categories))`,
        ).run(id, name, icons.includes(row.icon) ? row.icon : 'folder')
      }
      saveLink(db, link, id, null)
      imported++
    } catch (error) {
      if (error instanceof RequestError) throw new RequestError(`第 ${i + 1} 条数据：${error.message}`)
      throw error
    }
  }
  const summary = `导入 ${imported} 条，跳过 ${skipped} 条重复网址`
  audit(db, user, '批量导入', summary)
  return summary
}

function mutate(db, user, setCookie, method, resource, id, data) {
  const uid = user.id
  const admin = () => check(user.role === 'admin', '仅管理员可以执行此操作', 403)
  const linkById = (key) => {
    check(typeof key === 'string', '请选择有效的网址')
    const link = db.prepare('SELECT * FROM links WHERE id=? AND (owner IS NULL OR owner=?)').get(key, uid)
    check(link, '网址不存在或已被移除', 404)
    return link
  }
  const categoryById = (key) => {
    const cat = db.prepare('SELECT * FROM categories WHERE id=?').get(text(key, '分类', 64))
    check(cat, '分类不存在，请刷新后重试', 404)
    return cat
  }
  const action = `${method} ${resource}`
  switch (action) {
    case 'PUT favorites':
      linkById(id)
      db.prepare('INSERT OR IGNORE INTO favorites VALUES (?,?,?)').run(uid, id, Date.now())
      break
    case 'DELETE favorites':
      db.prepare('DELETE FROM favorites WHERE user=? AND link=?').run(uid, id)
      break
    case 'PUT shortcuts': {
      check(
        Array.isArray(data.ids) && data.ids.length <= 16 && new Set(data.ids).size === data.ids.length,
        '请最多选择 16 个不同的快捷网址',
      )
      db.prepare('DELETE FROM shortcuts WHERE user=?').run(uid)
      const insert = db.prepare('INSERT INTO shortcuts VALUES (?,?,?)')
      data.ids.forEach((key, index) => {
        linkById(key)
        insert.run(uid, key, index)
      })
      break
    }
    case 'POST visits':
      linkById(id)
      db.prepare(
        `INSERT INTO visits (user,link,lastAt) VALUES (?,?,?)
        ON CONFLICT(user,link) DO UPDATE SET lastAt=excluded.lastAt,count=visits.count+1`,
      ).run(uid, id, Date.now())
      db.prepare(
        `DELETE FROM visits WHERE user=? AND link NOT IN
        (SELECT link FROM visits WHERE user=? ORDER BY lastAt DESC LIMIT 100)`,
      ).run(uid, uid)
      break
    case 'DELETE visits':
      if (id) db.prepare('DELETE FROM visits WHERE user=? AND link=?').run(uid, id)
      else db.prepare('DELETE FROM visits WHERE user=?').run(uid)
      break
    case 'POST links':
    case 'PUT links': {
      const edit = method === 'PUT'
      const owner = edit ? linkById(id).owner : data.personal ? uid : null
      if (!owner) admin()
      const category = categoryById(data.category)
      const link = parseLink(data)
      saveLink(db, link, category.id, owner, edit ? id : null)
      if (!owner) audit(db, user, edit ? '编辑网址' : '添加网址', link.name)
      break
    }
    case 'DELETE links': {
      const link = linkById(id)
      if (!link.owner) admin()
      db.prepare('DELETE FROM links WHERE id=?').run(id)
      if (!link.owner) audit(db, user, '删除网址', link.name)
      break
    }
    case 'POST import':
      admin()
      return importLinks(db, user, data.links)
    case 'POST categories':
    case 'PUT categories': {
      admin()
      const name = text(data.name, '分类名称', 16)
      const icon = option(data.icon, icons)
      check(
        !db.prepare('SELECT 1 FROM categories WHERE name=? AND id!=?').get(name, id),
        '该分类名称已存在',
        409,
      )
      if (method === 'PUT') {
        categoryById(id)
        db.prepare('UPDATE categories SET name=?,icon=? WHERE id=?').run(name, icon, id)
      } else {
        db.prepare('INSERT INTO categories VALUES (?,?,?,(SELECT MAX(position)+1 FROM categories))').run(
          randomUUID(),
          name,
          icon,
        )
      }
      audit(db, user, method === 'PUT' ? '编辑分类' : '添加分类', name)
      break
    }
    case 'PUT order': {
      admin()
      const { ids } = data
      const total = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n
      check(
        Array.isArray(ids) && ids.length === total && new Set(ids).size === total,
        '分类已变化，请刷新后重试',
      )
      const update = db.prepare('UPDATE categories SET position=? WHERE id=?')
      ids.forEach((key, i) => update.run(i, categoryById(key).id))
      audit(db, user, '调整分类顺序', '已更新导航栏')
      break
    }
    case 'DELETE categories': {
      admin()
      const category = categoryById(id)
      check(
        !db.prepare('SELECT 1 FROM links WHERE category=?').get(id),
        '该分类仍包含公共或个人网址，请先移走网址',
      )
      check(db.prepare('SELECT COUNT(*) AS n FROM categories').get().n > 1, '至少保留一个分类')
      db.prepare('DELETE FROM categories WHERE id=?').run(id)
      audit(db, user, '删除分类', category.name)
      break
    }
    case 'PUT profile': {
      const name = text(data.name, '昵称', 16)
      const avatar = option(data.avatar, avatars)
      db.prepare('UPDATE users SET name=?,avatar=? WHERE id=?').run(name, avatar, uid)
      if (user.role === 'admin' && data.workspace !== undefined) {
        const title = text(data.workspace, '企业名称', 24)
        if (db.prepare('SELECT title FROM workspace').get().title !== title) {
          db.prepare('UPDATE workspace SET title=?').run(title)
          audit(db, user, '修改企业名称', title)
        }
      }
      break
    }
    case 'PUT preferences': {
      const prefs = JSON.parse(user.prefs)
      if ('theme' in data) prefs.theme = option(data.theme, ['light', 'dark', 'system'])
      if ('layout' in data) prefs.layout = option(data.layout, ['grid', 'list'])
      if ('engine' in data) prefs.engine = option(data.engine, ['local', 'bing', 'baidu', 'google'])
      if ('newTab' in data) prefs.newTab = bool(data.newTab)
      if ('showShortcuts' in data) prefs.showShortcuts = bool(data.showShortcuts)
      db.prepare('UPDATE users SET prefs=? WHERE id=?').run(JSON.stringify(prefs), uid)
      break
    }
    case 'PUT reads':
      db.prepare(`INSERT OR IGNORE INTO reads SELECT ?,id FROM notices WHERE (?='' OR id=?)`).run(uid, id, id)
      break
    case 'POST notices': {
      admin()
      const title = text(data.title, '标题', 40)
      const key = randomUUID()
      db.prepare('INSERT INTO notices VALUES (?,?,?,?)').run(
        key,
        title,
        text(data.body, '内容', 600),
        Date.now(),
      )
      db.prepare('INSERT INTO reads VALUES (?,?)').run(uid, key)
      audit(db, user, '发布公告', title)
      break
    }
    case 'DELETE notices': {
      admin()
      const deleted = db.prepare('DELETE FROM notices WHERE id=? RETURNING title').get(id)
      check(deleted, '该公告已删除', 404)
      audit(db, user, '删除公告', deleted.title)
      break
    }
    case 'POST setup': {
      admin()
      check(uid === 'owner' && !user.password, '账号登录已开启', 409)
      const account = username(data.username)
      db.prepare('UPDATE users SET username=?,password=? WHERE id=?').run(
        account,
        passwordHash(data.password),
        uid,
      )
      startSession(db, setCookie, uid)
      audit(db, user, '启用账号登录', account)
      break
    }
    case 'POST members': {
      admin()
      check(false, '单管理员模式不支持创建成员', 404)
      check(user.password, '请先为管理员启用账号登录')
      const key = randomUUID()
      const account = username(data.username)
      check(!db.prepare('SELECT id FROM users WHERE username=?').get(account), '该账号已存在', 409)
      const name = text(data.name, '成员姓名', 16)
      db.prepare(
        `INSERT INTO users (id,name,avatar,username,password,role,created) VALUES (?,?,?,?,?,?,?)`,
      ).run(key, name, 'violet', account, passwordHash(data.password), 'member', Date.now())
      seedShortcuts(db, key)
      audit(db, user, '添加成员', name)
      break
    }
    case 'PUT members': {
      admin()
      check(false, '单管理员模式不支持成员账号', 404)
      const member = db.prepare("SELECT name FROM users WHERE id=? AND role='member'").get(id)
      check(member, '成员不存在', 404)
      if (data.password !== undefined) {
        db.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash(data.password), id)
        audit(db, user, '重置成员密码', member.name)
      } else {
        db.prepare('UPDATE users SET enabled=? WHERE id=?').run(bool(data.enabled) ? 1 : 0, id)
        audit(db, user, data.enabled ? '启用成员' : '停用成员', member.name)
      }
      db.prepare('DELETE FROM sessions WHERE user=?').run(id)
      break
    }
    case 'PUT brand': {
      admin()
      check(!id, '接口不存在', 404)
      advanceConfig(db, 'brand', data.revision)
      audit(db, user, '更新站点品牌', saveBrand(db, data))
      break
    }
    case 'PUT ai-config': {
      admin()
      advanceConfig(db, 'ai', data.revision)
      const baseUrl = aiBaseUrl(data.baseUrl)
      const model = text(data.model, '模型名称', 120)
      check(!/[\r\n]/.test(model), '模型名称不能换行')
      const previous = JSON.parse(unseal(db.prepare("SELECT value FROM app_config WHERE key='ai'").get()?.value || '', db.secretKey))
      const clear = data.clearKey !== undefined && bool(data.clearKey)
      const replacement = text(data.apiKey, 'API 密钥', 500, true)
      if (!clear && !replacement && previous.apiKey) {
        const sameProvider = URL.canParse(previous.baseUrl) &&
          new URL(previous.baseUrl).origin === new URL(baseUrl).origin
        check(sameProvider, '更换服务商域名时，请填写新密钥或勾选清除当前密钥')
      }
      const apiKey = clear ? '' : replacement || previous.apiKey || ''
      check(!apiKey || /^[\x21-\x7e]+$/.test(apiKey), '密钥包含无效字符')
      const sameModel = baseUrl === previous.baseUrl && model === previous.model
      const info = modelInfo(data.modelInfo ?? (sameModel ? previous.modelInfo : null))
      const protocol = option(data.protocol || (sameModel ? previous.protocol : undefined) ||
        (serviceFamily(new URL(baseUrl).hostname) === 'compatible' && sameModel ? 'chat' : capabilities({ baseUrl, model, modelInfo: info }).protocol),
        ['responses', 'chat', 'messages', 'gemini', 'dashscope'])
      const legacyVision = data.vision === undefined
        ? previous.vision === true && baseUrl === previous.baseUrl && model === previous.model
        : bool(data.vision)
      const vision = capabilities({ baseUrl, model, modelInfo: info, vision: legacyVision }).maxImages !== 0
      db.prepare("INSERT INTO app_config (key,value) VALUES ('ai',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(seal(JSON.stringify({ baseUrl, model, apiKey, protocol, vision, modelInfo: info }), db.secretKey))
      audit(db, user, '更新 AI 服务配置', `${model} @ ${new URL(baseUrl).host} · ${vision ? '图文' : '文字'}`)
      break
    }
    case 'PUT password':
      check(matches(data.current, user.password), '当前密码不正确')
      db.prepare('UPDATE users SET password=? WHERE id=?').run(passwordHash(data.password), uid)
      db.prepare('DELETE FROM sessions WHERE user=?').run(uid)
      startSession(db, setCookie, uid)
      break
    default:
      throw new RequestError('找不到这个操作', 404)
  }
}

const attempts = new Map()
export function currentUser(db, req) {
  const token = tokenDigest(sessionToken(req))
  const owner = db.prepare("SELECT * FROM users WHERE id='owner'").get()
  return owner.password
    ? db
        .prepare(
          `SELECT u.* FROM users u JOIN sessions s ON u.id=s.user
    WHERE s.token=? AND s.expires>? AND u.enabled=1 AND u.id='owner'`,
        )
        .get(token, Date.now())
    : null
}
export function handleApi(db, req, res, path, body, secure = false) {
  const setCookie = (token, maxAge) => res.setHeader('Set-Cookie',
    `starship_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`)
  const match = /^\/api\/([a-z-]+)(?:\/([a-z0-9-]+))?$/.exec(path)
  check(match, '接口不存在', 404)
  const [, resource, id = ''] = match
  if (resource === 'brand' && !id && req.method === 'GET') return brand(db)
  if (resource === 'setup' && req.method === 'GET') {
    const owner = db.prepare("SELECT password FROM users WHERE id='owner'").get()
    return { needsSetup: !owner?.password }
  }
  if (resource === 'setup' && req.method === 'POST') {
    const owner = db.prepare("SELECT * FROM users WHERE id='owner'").get()
    check(owner && !owner.password, '管理员密码已经设置，请登录', 409)
    const password = passwordHash(body.password)
    db.prepare("UPDATE users SET username='admin',password=? WHERE id='owner'").run(password)
    startSession(db, setCookie, owner.id)
    audit(db, { ...owner, name: '管理员' }, '设置管理员密码', '首次初始化')
    return state(db, owner.id)
  }
  const user = currentUser(db, req)
  if (resource === 'session' && req.method === 'POST') {
    const ip = req.socket.remoteAddress
    const failures = (attempts.get(ip) || []).filter((t) => t > Date.now() - 60_000)
    check(failures.length < 10, '尝试次数较多，请稍后再试', 429)
    const owner = db.prepare("SELECT * FROM users WHERE id='owner' AND enabled=1").get()
    const member = owner?.password && matches(body.password, owner.password) ? owner : null
    if (!member || !matches(body.password, member.password)) {
      attempts.set(ip, [...failures, Date.now()])
      throw new RequestError('账号或密码不正确，或账号已停用', 401)
    }
    attempts.delete(ip)
    startSession(db, setCookie, member.id)
    return state(db, member.id)
  }
  if (resource === 'session' && req.method === 'DELETE') {
    const rawToken = sessionToken(req)
    if (rawToken) db.prepare('DELETE FROM sessions WHERE token=?').run(tokenDigest(rawToken))
    setCookie('', 0)
    return { signedOut: true }
  }
  check(user, '请先登录', 401)
  if (resource === 'state' && req.method === 'GET') return state(db, user.id)
  const message = transaction(db, () => mutate(db, user, setCookie, req.method, resource, id, body))
  return { ...state(db, user.id), message }
}
