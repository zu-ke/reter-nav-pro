import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { loadSecretKey, unseal } from './secrets.mjs'
import { defaultFavorites, defaultShortcuts, sections } from './catalog.mjs'

export const initialPrefs = {
  theme: 'dark',
  newTab: true,
  engine: 'local',
  layout: 'grid',
  showShortcuts: true,
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function openDatabase(file) {
  const db = new DatabaseSync(file)
  db.secretKey = file === ':memory:' ? randomBytes(32) : loadSecretKey(`${file}.key`)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS workspace (
      id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT 'astronaut',
      username TEXT UNIQUE COLLATE NOCASE, password TEXT, role TEXT CHECK(role IN ('admin','member')) NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, prefs TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE, icon TEXT NOT NULL, position INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS links (
      id TEXT PRIMARY KEY, category TEXT NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL, url TEXT NOT NULL, description TEXT NOT NULL, logo TEXT,
      keywords TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT 'violet',
      owner TEXT REFERENCES users(id) ON DELETE CASCADE, position INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS unique_urls ON links(url, COALESCE(owner,''));
    CREATE TABLE IF NOT EXISTS favorites (
      user TEXT REFERENCES users(id) ON DELETE CASCADE, link TEXT REFERENCES links(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, PRIMARY KEY(user,link)
    );
    CREATE TABLE IF NOT EXISTS shortcuts (
      user TEXT REFERENCES users(id) ON DELETE CASCADE, link TEXT REFERENCES links(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, PRIMARY KEY(user,link)
    );
    CREATE TABLE IF NOT EXISTS visits (
      user TEXT REFERENCES users(id) ON DELETE CASCADE, link TEXT REFERENCES links(id) ON DELETE CASCADE,
      lastAt INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(user,link)
    );
    CREATE TABLE IF NOT EXISTS notices (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reads (
      user TEXT REFERENCES users(id) ON DELETE CASCADE, notice TEXT REFERENCES notices(id) ON DELETE CASCADE,
      PRIMARY KEY(user,notice)
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY, value TEXT NOT NULL
    );
  `)
  if (!db.prepare('SELECT id FROM workspace').get())
    transaction(db, () => {
      const now = Date.now()
      db.prepare('INSERT INTO workspace VALUES (1, ?)').run('星舟科技')
      db.prepare('INSERT INTO users (id,name,avatar,role,created) VALUES (?,?,?,?,?)').run(
        'owner',
        '林知远',
        'pilot',
        'admin',
        now,
      )
      const category = db.prepare('INSERT INTO categories VALUES (?,?,?,?)')
      const site = db.prepare(`INSERT INTO links
      (id,category,name,url,description,logo,keywords,position,created) VALUES (?,?,?,?,?,?,?,?,?)`)
      sections.forEach(([key, title, icon, items], order) => {
        category.run(key, title, icon, order)
        items.forEach(([id, name, description, url, logo, keywords], i) => {
          site.run(id, key, name, new URL(`https://${url}`).href, description, logo, keywords || '', i, now)
        })
      })
      seedShortcuts(db, 'owner')
      const fav = db.prepare('INSERT INTO favorites VALUES (?,?,?)')
      defaultFavorites.forEach((id, i) => fav.run('owner', id, now - i))
      db.prepare('INSERT INTO audit (actor,action,detail,created) VALUES (?,?,?,?)').run(
        '系统',
        '初始化工作空间',
        `已载入 ${sections.length} 个分类和 ${sections.reduce((n, section) => n + section[3].length, 0)} 个公共网址`,
        now,
      )
    })
  return db
}

export function seedShortcuts(db, user) {
  const insert = db.prepare(`INSERT INTO shortcuts (user,link,position)
    SELECT ?, id, ? FROM links WHERE id=? AND owner IS NULL`)
  defaultShortcuts.forEach((link, i) => insert.run(user, i, link))
}

export function audit(db, user, action, detail) {
  db.prepare('INSERT INTO audit (actor,action,detail,created) VALUES (?,?,?,?)').run(
    user.name,
    action,
    detail,
    Date.now(),
  )
}

export function brand(db) {
  const row = db.prepare("SELECT value FROM app_config WHERE key='brand'").get()
  const saved = row ? JSON.parse(row.value) : {}
  return { title: saved.title || '星舟导航', logo: saved.logo || null, favicon: saved.favicon || null }
}

export function configRevision(db, key) {
  return db.prepare('SELECT value FROM app_config WHERE key=?').get(`${key}:revision`)?.value ?? 'initial'
}

export function state(db, userId) {
  const profile = db.prepare('SELECT id,name,avatar,role,username,prefs FROM users WHERE id=?').get(userId)
  profile.prefs = { ...initialPrefs, ...JSON.parse(profile.prefs) }
  const data = {
    brand: brand(db),
    workspace: db.prepare('SELECT title FROM workspace').get().title,
    profile,
    categories: db.prepare('SELECT * FROM categories ORDER BY position').all(),
    links: db
      .prepare(
        `SELECT id,category,name,url,description,logo,keywords,color,created,(owner IS NOT NULL) AS personal
      FROM links WHERE owner IS NULL OR owner=? ORDER BY position,created DESC,name`,
      )
      .all(userId),
    favorites: db
      .prepare('SELECT link FROM favorites WHERE user=? ORDER BY created DESC')
      .all(userId)
      .map((row) => row.link),
    shortcuts: db
      .prepare('SELECT link FROM shortcuts WHERE user=? ORDER BY position')
      .all(userId)
      .map((row) => row.link),
    visits: db.prepare('SELECT link,lastAt,count FROM visits WHERE user=? ORDER BY lastAt DESC').all(userId),
    // Hide only the original onboarding notice. Keep custom notices and read receipts intact.
    notices: db
      .prepare(
        `SELECT n.*,r.user IS NOT NULL AS seen FROM notices n
      LEFT JOIN reads r ON r.notice=n.id AND r.user=?
      WHERE NOT (n.id='welcome' AND n.title='欢迎使用星舟导航' AND n.body=?)
      ORDER BY n.created DESC`,
      )
      .all(userId, '按 Ctrl + K 快速搜索，点击星标收藏网址。你也可以在「快捷访问」中添加常用应用，拖动调整顺序。'),
  }
  if (profile.role === 'admin') {
    data.configRevisions = { brand: configRevision(db, 'brand'), ai: configRevision(db, 'ai') }
    data.members = db
      .prepare('SELECT id,name,username,role,enabled,avatar,created FROM users ORDER BY created')
      .all()
    data.audit = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 100').all()
    const ai = db.prepare("SELECT value FROM app_config WHERE key='ai'").get()?.value
    const config = ai ? JSON.parse(unseal(ai, db.secretKey)) : {}
    data.aiConfig = {
      baseUrl: config.baseUrl || 'https://api.openai.com/v1',
      model: config.model || '',
      hasKey: Boolean(config.apiKey),
      vision: config.vision === true,
      keyHint: config.apiKey ? `••••${config.apiKey.length > 4 ? config.apiKey.slice(-4) : ''}` : '',
    }
  }
  return data
}
