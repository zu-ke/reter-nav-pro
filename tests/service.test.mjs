import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter, once } from 'node:events'
import { makeServer } from '../server/index.mjs'
import { normalizeUrl } from '../server/api.mjs'
import { aiStatus, streamChat } from '../server/ai.mjs'
import { sections } from '../server/catalog.mjs'
import { openDatabase, state } from '../server/database.mjs'

async function fixture(t, file, initialize = true, fetcher = () => assert.fail('Unexpected AI request')) {
  const server = await makeServer({ file, legacyEnv: {}, fetcher })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api/`
  const stop = async () => {
    if (!server.listening) return
    server.close()
    await once(server, 'close')
  }
  t.after(stop)
  function client() {
    let cookie
    return async (path = 'state', method = 'GET', body = {}, status = 200) => {
      const headers = { 'content-type': 'application/json' }
      if (cookie) headers.cookie = cookie
      const res = await fetch(base + path, {
        method,
        headers,
        body: method === 'GET' ? undefined : JSON.stringify(body),
      })
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
      const data = res.headers.get('content-type')?.includes('text/event-stream') ? await res.text() : await res.json()
      assert.equal(res.status, status, `${path} ${method} ${data.error || ''}`)
      return data
    }
  }
  const request = client()
  if (initialize) {
    const setup = await request('setup')
    if (setup.needsSetup) await request('setup', 'POST', { password: 'personal-test-password' })
    else await request('session', 'POST', { password: 'personal-test-password' })
  }
  return { request, client, stop, base }
}

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const image = (url = png) => ({ type: 'image_url', image_url: { url } })
const user = (content) => ({ role: 'user', content })
const settings = { baseUrl: 'https://mock.invalid/v1', model: 'local-test-model', apiKey: 'local-test-value' }
const stream = (body) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
const delta = 'data: {"choices":[{"delta":{"content":"部分回答"}}]}\r\n\r\n'

test('AI status, settings and chat agree on the endpoint and vision is opt-in', async (t) => {
  const { request, client } = await fixture(t)
  await client()('ai/chat', 'POST', {}, 401)
  await client()('ai/status', 'GET', {}, 401)
  await request('ai/chat', 'POST', { messages: [user('你好')] }, 503)
  for (const baseUrl of ['https://mock.invalid:4000/v1', 'http://mock.invalid', 'https://mock.invalid/v1?key=ignored',
    'https://mock.invalid/#frag', 'https://user@mock.invalid', 'https://mock.invalid/v1/chat/completions']) {
    assert.equal(aiStatus({ ...settings, baseUrl }).ready, false)
    await request('ai-config', 'PUT', { ...settings, baseUrl }, 400)
  }
  await request('ai-config', 'PUT', { ...settings, vision: 'true' }, 400)
  const saved = await request('ai-config', 'PUT', settings)
  assert.equal(saved.aiConfig.vision, false)
  const unsupported = await request('ai/chat', 'POST', { messages: [user([image()])] }, 400)
  assert.match(unsupported.error, /图片输入/)
  await request('ai-config', 'PUT', { ...settings, apiKey: '', vision: true })
  const status = await request('ai/status')
  assert.equal(status.ready, true)
  assert.equal(status.vision, true)
  assert.ok(!JSON.stringify(status).includes(settings.apiKey))
})

test('blank credentials never move between providers, and invalid clear options leave the prior configuration intact', async (t) => {
  const { request } = await fixture(t)
  const initial = (await request('ai-config', 'PUT', { ...settings, vision: true })).aiConfig
  const changed = { baseUrl: 'https://second.invalid/v1', model: settings.model, apiKey: '' }
  await request('ai-config', 'PUT', { ...settings, clearKey: 'false' }, 400)
  await request('ai-config', 'PUT', changed, 400)
  assert.deepEqual((await request()).aiConfig, initial)
  const sameHost = await request('ai-config', 'PUT', { ...settings, model: 'second-model', apiKey: '' })
  assert.equal(sameHost.aiConfig.keyHint, initial.keyHint)
  assert.equal(sameHost.aiConfig.vision, false)
  const replaced = await request('ai-config', 'PUT', { ...changed, apiKey: 'tiny' })
  assert.equal(replaced.aiConfig.hasKey, true)
  assert.ok(!replaced.aiConfig.keyHint.includes('tiny'))
  const cleared = await request('ai-config', 'PUT', { ...settings, apiKey: '', clearKey: true })
  assert.equal(cleared.aiConfig.hasKey, false)
  assert.equal((await request('ai/status')).ready, false)
})

test('AI forwards only validated user image parts and still accepts legacy strings', async (t) => {
  const sent = []
  const { request } = await fixture(t, undefined, true, async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) })
    return stream(`${delta}data: [DONE]\n\n`)
  })
  await request('ai-config', 'PUT', { ...settings, vision: true })
  const messages = [user('第一条'), { role: 'assistant', content: '回答' }, user([{ type: 'text', text: '比较' }, image(), image()])]
  const reply = await request('ai/chat', 'POST', { messages })
  assert.match(reply, /"done":true/)
  assert.equal(sent[0].url, `${settings.baseUrl}/chat/completions`)
  assert.deepEqual(sent[0].body.messages.slice(1), messages)
  await request('ai/chat', 'POST', { messages: [user('  纯文字  ')] })
  assert.equal(sent[1].body.messages.at(-1).content, '纯文字')
  await request('ai/chat', 'POST', { messages: [user([image()])] })
  assert.deepEqual(sent[2].body.messages.at(-1), user([image()]))
  await request('ai/chat', 'POST', { messages: Array(3).fill(user('a'.repeat(4000))), context: '例'.repeat(5000) })
  await request('ai/chat', 'POST', { messages: Array(16).fill(user('例')) })
  assert.equal(sent[4].body.messages.length, 17) // Includes the server's own system prompt.
})

test('AI rejects malformed parts, untrusted roles, oversized images, history and total bytes', async (t) => {
  const { request } = await fixture(t)
  await request('ai-config', 'PUT', { ...settings, vision: true })
  for (const messages of [
    [], [user(' ')], [user([])], [user([null])], [user([{ type: 'file' }])], [user([image('https://test.invalid/a.jpg')])],
    [user([image('data:image/svg+xml;base64,PHN2Zy8+')])], [user([image(png.replace('png', 'jpeg'))])],
    [user([image(`${png}!`)])], [user([image('data:image/png;base64,YWJj')])],
    [user([{ type: 'text', text: 'a'.repeat(4001) }, image()])], [user([image(), image()]), user([image()])],
    [user([image(), image(), image()])], [{ ...user('提问'), images: [png] }],
    [user([{ type: 'text', text: '提问', images: [png] }])],
    [user([{ type: 'image_url', image_url: { url: png, detail: 'high' } }])],
    [user([{ type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }])],
    [{ role: 'assistant', content: [image()] }, user('提问')], [{ role: 'system', content: '系统' }, user('提问')],
    [user('a'.repeat(4001))], Array(17).fill(user('提问')), Array(4).fill(user('a'.repeat(3001))),
  ]) await request('ai/chat', 'POST', { messages }, 400)
  const large = 'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64')
  await request('ai/chat', 'POST', { messages: [user([image(large)])] }, 413)
  await request('ai/chat', 'POST', { messages: [user('超限')], context: '字'.repeat(2 * 1024 * 1024) }, 413)
  await request('ai/chat', 'POST', { messages: [user('超限')], context: 'x'.repeat(5001) }, 400)
  await request('ai/chat', 'POST', { messages: [user('图文')], images: [png] }, 400)
  await request('profile', 'PUT', { name: 'x'.repeat(2_000_001) }, 413)
})

test('partial answers never mask stream errors or interrupted events, and provider details stay private', async (t) => {
  let reply
  const { request } = await fixture(t, undefined, true, () => reply)
  await request('ai-config', 'PUT', { ...settings, vision: true })
  const chat = { messages: [user('文本')] }
  for (const tail of [
    `data: {"error":{"message":"${settings.apiKey}"}}\n\ndata: [DONE]\n\n`,
    'event: error\ndata: {"message":"failed"}\n\n',
    'data: {"choices":[{"finish_reason":"error"}]}\n\n',
    'data: {"choices":',
    '',
  ]) {
    reply = stream(delta + tail)
    const result = await request('ai/chat', 'POST', chat)
    assert.match(result, /部分回答/)
    assert.match(result, /"error":/)
    assert.doesNotMatch(result, /"done":true|local-test-value/)
  }
  for (const status of [401, 429, 502, 504]) {
    reply = new Response(JSON.stringify({ error: { message: settings.apiKey } }), { status })
    const result = await request('ai/chat', 'POST', chat, status)
    assert.ok(!result.error.includes(settings.apiKey))
  }
  reply = new Response('unsupported', { status: 400 })
  const rejected = await request('ai/chat', 'POST', { messages: [user([image()])] }, 502)
  assert.match(rejected.error, /图片/)
})

test('failed SSE events and status envelopes terminate the stream even before an upstream [DONE]', async () => {
  // Exercise the real stream decoder without sharing the HTTP fixture's per-IP rate limit.
  async function events(tail) {
    const chunks = []
    const response = Object.assign(new EventEmitter(), {
      writeHead(status) { assert.equal(status, 200); this.headersSent = true },
      write(chunk) { chunks.push(JSON.parse(chunk.slice(6))); return true },
      end() { this.writableEnded = true },
    })
    await streamChat({ socket: { remoteAddress: 'stream-fixture' } }, response,
      { messages: [user('测试')] }, settings,
      async () => stream(`${delta}${tail}\n\ndata: [DONE]\n\n`))
    assert.ok(response.writableEnded)
    return chunks
  }
  for (const [tail, status] of [
    ['data: {"status":"failed","message":"private"}', 502],
    ['data: {"status":400,"code":"bad_request","message":"private"}', 502],
    ['event: response.failed\ndata: {"message":"private"}', 502],
    ['event: response.failed\ndata: [DONE]', 502],
    ['event: error\ndata: {"code":"429","message":"private"}', 429],
    ['data: {"type":"response.failed","response":{"error":{"status":401}}}', 401],
    ['data: {"response":{"status":"failed","error":{"code":"504"}}}', 504],
    ['data: {"status":"error","code":429}', 429],
    ['data: {"status":"403","message":"private"}', 401],
    ['data: {"success":false,"code":"quota_exhausted"}', 502],
    ['data: {"type":"response.incomplete","response":{"status":"incomplete"}}', 502],
    ['event: failed', 502],
  ]) {
    const chunks = await events(tail)
    assert.equal(chunks.length, 2, tail)
    assert.deepEqual(chunks[0], { text: '部分回答' })
    assert.equal(chunks[1].status, status, tail)
    assert.ok(chunks[1].error && !chunks[1].error.includes('private'))
    assert.ok(!chunks.some(chunk => chunk.done), tail)
  }
  assert.deepEqual(await events('data: {"status":200,"code":0,"error":null,"usage":{"total_tokens":10}}'),
    [{ text: '部分回答' }, { done: true }])
})

test('stale settings writes cannot revert a newer brand, model, key or vision value', async (t) => {
  const { request, client } = await fixture(t)
  const second = client()
  const initial = await second('session', 'POST', { password: 'personal-test-password' })
  const versions = initial.configRevisions
  assert.ok(versions?.brand && versions.ai)
  const renamed = await request('brand', 'PUT', { title: '新标题', revision: versions.brand })
  assert.notEqual(renamed.configRevisions.brand, versions.brand)
  assert.equal(renamed.configRevisions.ai, versions.ai)
  await second('brand', 'PUT', { title: initial.brand.title, logo: png, revision: versions.brand }, 409)
  assert.deepEqual(await second('brand'), renamed.brand)
  const changed = await request('ai-config', 'PUT', { ...settings, vision: true, revision: versions.ai })
  assert.notEqual(changed.configRevisions.ai, versions.ai)
  await second('ai-config', 'PUT', {
    ...settings, apiKey: '', clearKey: true, model: 'outdated', vision: false, revision: versions.ai,
  }, 409)
  assert.deepEqual((await second()).aiConfig, changed.aiConfig)
  const prior = changed.configRevisions.ai
  await second('ai-config', 'PUT', { ...settings, model: '', revision: prior }, 400)
  assert.deepEqual((await request()).configRevisions, changed.configRevisions)
  const fresh = await second('ai-config', 'PUT', { ...settings, vision: false, revision: prior })
  assert.equal(fresh.aiConfig.vision, false)
  assert.equal(fresh.configRevisions.brand, renamed.configRevisions.brand)
  await request('ai-config', 'PUT', { ...settings, revision: prior, vision: true }, 409)
  assert.deepEqual((await request()).aiConfig, fresh.aiConfig)
})

test('brand has public read-only metadata, authenticated writes and tightly bounded local icons', async (t) => {
  const { request, client, base } = await fixture(t, undefined, false)
  const initial = { title: '星舟导航', logo: null, favicon: null }
  assert.deepEqual(await request('brand'), initial)
  const brand = { title: '我的书签', logo: png, favicon: png }
  await request('brand', 'PUT', brand, 401)
  await request('setup', 'POST', { password: 'personal-test-password' })
  await request('ai-config', 'PUT', settings)
  const saved = (await request('brand', 'PUT', brand)).brand
  const anonymous = client()
  await anonymous('brand', 'PUT', brand, 401)
  await anonymous('brand/ai', 'GET', {}, 401)
  const crossOrigin = await fetch(new URL('brand', base), {
    method: 'PUT',
    headers: { Origin: 'https://other.invalid', 'Content-Type': 'application/json' },
    body: JSON.stringify(brand),
  })
  assert.equal(crossOrigin.status, 403)
  assert.deepEqual(await anonymous('brand'), saved)
  assert.deepEqual(Object.keys(saved).sort(), ['favicon', 'logo', 'title'])
  assert.equal(saved.title, brand.title)
  for (const key of ['logo', 'favicon']) {
    assert.ok(saved[key].startsWith(`/api/brand/${key}?`))
    const asset = await fetch(new URL(saved[key], base))
    assert.equal(asset.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await asset.arrayBuffer()).toString('base64'), png.split(',')[1])
  }
  for (const title of ['', ' ', 'a'.repeat(33), 'abc\nabc']) await request('brand', 'PUT', { title }, 400)
  for (const logo of ['https://test.invalid/logo.png', '//test.invalid', 'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zy8+', png.replace('png', 'webp'), 'data:image/png;base64,aGVsbG8=']) {
    await request('brand', 'PUT', { ...brand, logo }, 400)
  }
  for (const [key, kib] of [['logo', 256], ['favicon', 128]]) {
    const oversized = 'data:image/png;base64,' + Buffer.alloc(kib * 1024 + 1).toString('base64')
    await request('brand', 'PUT', { ...brand, [key]: oversized }, 413)
  }
  assert.deepEqual((await request()).brand, saved)
  assert.deepEqual((await request('brand', 'PUT', initial)).brand, initial)
  assert.equal((await fetch(new URL(saved.logo, base))).status, 404)
  assert.equal((await request()).aiConfig.hasKey, true)
})

const oldStarterNotice = [
  '欢迎使用星舟导航',
  '按 Ctrl + K 快速搜索，点击星标收藏网址。你也可以在「快捷访问」中添加常用应用，拖动调整顺序。',
]

test('existing password-protected workspaces gain app_config without changing saved navigation or login', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'starship-legacy-'))
  const file = join(temp, 'legacy.sqlite')
  // Build an isolated old installation with its own editor preferences and custom links.
  const first = await fixture(t, file)
  const custom = await first.request('categories', 'POST', { name: '私人目录', icon: 'folder' })
  const category = custom.categories.at(-1)
  const added = await first.request('links', 'POST', { name: '原有条目', url: 'https://legacy.invalid', category: category.id })
  const link = added.links.find(item => item.category === category.id)
  await first.request('shortcuts', 'PUT', { ids: [link.id, 'wps'] })
  await first.request('favorites/' + link.id, 'PUT')
  await first.request('visits/' + link.id, 'POST')
  const before = await first.request('preferences', 'PUT', { layout: 'list', showShortcuts: false })
  await first.stop()
  const old = new DatabaseSync(file)
  try {
    // Simulate the schema predating app_config. This file only exists for this test.
    old.exec('ALTER TABLE app_config RENAME TO prior_empty_config')
    const insert = old.prepare('INSERT INTO notices VALUES (?,?,?,?)')
    insert.run('welcome', ...oldStarterNotice, 1)
    insert.run('team', '部门通知', '周四例会', 2)
  } finally {
    old.close()
  }
  const second = await fixture(t, file)
  const after = await second.request()
  assert.equal(after.profile.username, 'admin')
  for (const key of ['profile', 'categories', 'links', 'favorites', 'shortcuts', 'visits']) assert.deepEqual(after[key], before[key])
  assert.deepEqual(after.notices, [{ id: 'team', title: '部门通知', body: '周四例会', created: 2, seen: 0 }])
  assert.deepEqual((await second.request('reads', 'PUT')).notices, [{ ...after.notices[0], seen: 1 }])
  assert.equal(after.brand.title, '星舟导航')
  assert.equal(after.aiConfig.vision, false)
  await second.request('brand', 'PUT', { title: '升级测试', favicon: png })
  await second.stop()
  rmSync(temp, { recursive: true })
})

test('starter catalog and assets are self-contained', async (t) => {
  const { request } = await fixture(t)
  const data = await request()
  assert.equal(data.categories.length, sections.length)
  assert.equal(data.links.length, sections.reduce((n, section) => n + section[3].length, 0))
  assert.ok(data.categories.length > 0 && data.categories.length < 8)
  assert.ok(data.shortcuts.length > 0 && data.shortcuts.length < 7)
  assert.equal(new Set(data.links.map((link) => link.url)).size, data.links.length)
  for (const link of data.links) {
    assert.ok(existsSync(`public/logos/${link.logo}`), link.logo)
    assert.ok(data.categories.find((c) => c.id === link.category))
  }
  assert.ok(data.shortcuts.every((id) => data.links.find((link) => link.id === id)))
  assert.deepEqual(data.notices, [])
  const announcement = { title: '团队公告', body: '周五例会' }
  const published = await request('notices', 'POST', announcement)
  assert.equal(published.notices[0].title, announcement.title)
  assert.equal(published.notices[0].seen, 1)
  assert.ok((await request('health')).ok)
})

test('the old starter notice stays in storage without hiding user announcements', (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const insert = db.prepare('INSERT INTO notices VALUES (?,?,?,?)')
  insert.run('welcome', ...oldStarterNotice, 1)
  insert.run('published', ...oldStarterNotice, 2)
  db.prepare('INSERT INTO reads VALUES (?,?)').run('owner', 'welcome')
  const announcements = () => state(db, 'owner').notices.map(n => n.id)
  assert.deepEqual(announcements(), ['published'])
  assert.equal(state(db, 'owner').notices[0].seen, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM notices').get().count, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reads').get().count, 1)
  db.prepare('UPDATE notices SET body=? WHERE id=?').run('管理员重新编辑的公告', 'welcome')
  assert.deepEqual(announcements(), ['published', 'welcome'])
})

test('URL input handles normal websites and local enterprise addresses', () => {
  assert.equal(normalizeUrl(' example.org '), 'https://example.org/')
  assert.equal(normalizeUrl('http://intranet:9800/'), 'http://intranet:9800/')
  for (const url of [
    'javascript:alert(1)',
    'file:///folder',
    'data:text/plain,123',
    'http://user:pass@example.org',
  ]) {
    assert.throws(() => normalizeUrl(url))
  }
})

test('editing, categories, favorite and history lifecycle', async (t) => {
  const { request } = await fixture(t)
  const initial = await request()
  const c = { name: '本地服务', icon: 'globe' }
  const cat = (await request('categories', 'POST', c)).categories.at(-1)
  await request('categories', 'POST', c, 409)
  const item = { name: '应用门户', category: cat.id, url: 'example.org', description: '内部站点' }
  const link = (await request('links', 'POST', item)).links[0]
  assert.equal(link.url, 'https://example.org/')
  await request('links', 'POST', item, 409)
  await request(`categories/${cat.id}`, 'DELETE', {}, 400)
  assert.equal(
    (await request(`links/${link.id}`, 'PUT', { ...item, name: '新名称' })).links[0].name,
    '新名称',
  )
  assert.equal((await request(`favorites/${link.id}`, 'PUT')).favorites[0], link.id)
  assert.equal((await request(`visits/${link.id}`, 'POST')).visits[0].count, 1)
  assert.equal((await request(`visits/${link.id}`, 'POST')).visits[0].count, 2)
  assert.deepEqual((await request('shortcuts', 'PUT', { ids: [link.id, 'wps'] })).shortcuts, [link.id, 'wps'])
  await request('shortcuts', 'PUT', { ids: ['removed'] }, 404)
  assert.deepEqual((await request()).shortcuts, [link.id, 'wps'])
  const last = await request(`links/${link.id}`, 'DELETE')
  assert.ok(!last.favorites.includes(link.id))
  assert.deepEqual(last.shortcuts, ['wps'])
  assert.deepEqual(last.visits, [])
  assert.equal((await request(`categories/${cat.id}`, 'DELETE')).categories.length, initial.categories.length)
})

test('batch import is atomic and skips duplicates', async (t) => {
  const { request } = await fixture(t)
  const initial = await request()
  const one = { category: '旅行', name: '车票', url: 'example.org' }
  await request('import', 'POST', { links: [one, { ...one, url: '' }] }, 400)
  assert.equal((await request()).categories.length, initial.categories.length)
  const result = await request('import', 'POST', { links: [one, one] })
  assert.equal(result.categories.length, initial.categories.length + 1)
  assert.equal(result.links.length, initial.links.length + 1)
  assert.ok(result.message.includes('跳过 1 条'))
})

test('first visit requires setup and changes require the single administrator', async (t) => {
  const { request, client } = await fixture(t, undefined, false)
  assert.deepEqual(await request('setup'), { needsSetup: true })
  await request('state', 'GET', {}, 401)
  await request('categories', 'POST', { name: 'blocked', icon: 'globe' }, 401)
  const admin = client()
  const state = await admin('setup', 'POST', { password: 'personal-test-password' })
  assert.equal(state.profile.role, 'admin')
  assert.equal((await admin('setup')).needsSetup, false)
  await client()('session', 'POST', { password: 'wrong-password' }, 401)
  const anonymous = client()
  await anonymous('state', 'GET', {}, 401)
  await admin('members', 'POST', { username: 'other', password: 'member-password', name: 'other' }, 404)
  await admin('ai-config', 'PUT', { baseUrl: 'https://api.openai.com/v1', model: 'test-model', apiKey: 'secret-example-key' })
  const current = await admin()
  assert.equal(current.aiConfig.hasKey, true)
  assert.equal(current.aiConfig.keyHint, '••••-key')
  assert.equal(JSON.stringify(current).includes('secret-example-key'), false)
  await admin('session', 'DELETE')
  await admin('state', 'GET', {}, 401)
})

test('saved settings survive service restart without reseeding', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'starship-check-'))
  const file = join(temp, 'db.sqlite')
  const first = await fixture(t, file)
  const initial = await first.request()
  const brand = (await first.request('brand', 'PUT', { title: '持久化', logo: png })).brand
  await first.request('preferences', 'PUT', { theme: 'dark', layout: 'list' })
  await first.request('links/github', 'DELETE')
  await first.request('ai-config', 'PUT', {
    baseUrl: 'https://api.openai.com/v1',
    model: 'persisted-test-model',
    apiKey: 'persistent-secret-key',
    vision: true,
  })
  const raw = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(raw.prepare("SELECT value FROM app_config WHERE key='ai'").get().value.includes('persistent-secret-key'), false)
  } finally {
    raw.close()
  }
  await first.stop()
  const second = await fixture(t, file)
  const data = await second.request()
  assert.equal(data.profile.prefs.theme, 'dark')
  assert.equal(data.links.length, initial.links.length - 1)
  assert.ok(!data.links.some((link) => link.id === 'github'))
  assert.deepEqual(data.brand, brand)
  assert.equal(data.aiConfig.vision, true)
  assert.equal(data.aiConfig.model, 'persisted-test-model')
  assert.equal(data.aiConfig.keyHint, '••••-key')
  await second.stop()
  rmSync(temp, { recursive: true })
})

test('online backup preserves active data and does not retain login sessions', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'starship-backup-'))
  const live = await fixture(t, join(temp, 'starship.sqlite'))
  const account = { username: 'admin', password: 'personal-test-password' }
  await live.request('visits/github', 'POST')
  const dir = join(temp, 'snapshots')
  execFileSync(process.execPath, ['scripts/backup.mjs', dir], {
    env: { ...process.env, STARSHIP_DATA: temp },
    windowsHide: true,
  })
  const backupFile = join(dir, readdirSync(dir).find((f) => f.endsWith('.sqlite')))
  assert.equal(existsSync(`${backupFile}.key`), true)
  const snapshot = new DatabaseSync(backupFile, { readOnly: true })
  try {
    assert.equal(snapshot.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
    assert.equal(snapshot.prepare('SELECT count FROM visits WHERE link=?').get('github').count, 1)
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal((await live.request()).profile.username, account.username)
  } finally {
    snapshot.close()
    await live.stop()
    rmSync(temp, { recursive: true })
  }
})
