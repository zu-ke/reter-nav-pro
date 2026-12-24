import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { makeServer } from '../server/index.mjs'
import { defaultShortcuts, sections } from '../server/catalog.mjs'

// A test server never contacts an actual provider or opens a real workspace.
const staticDir = resolve(process.env.STARSHIP_UI_DIST || 'dist')
const pictures = process.env.STARSHIP_UI_SCREENSHOTS
async function capture(page, name, fullPage = false) {
  if (pictures) await page.screenshot({
    path: join(pictures, `${name}.png`), fullPage, animations: 'disabled', style: '.toast { visibility: hidden }',
  })
}
const defaultUrls = new Map(sections.flatMap(([, , , links]) => links.map(([id, , , url]) => [id, new URL(`https://${url}`).href])))
const shortcutUrls = defaultShortcuts.map(id => defaultUrls.get(id))
assert.ok(existsSync(join(staticDir, 'index.html')), 'Run npm run build first')
let provider = () => { throw new Error('Unexpected provider call') }
const server = await makeServer({ staticDir, fetcher: (...args) => provider(...args) })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}`
let browser
const errors = []
const unexpectedRequests = []
const expectedChatErrors = new WeakMap()
function byButton(page, name) {
  return page.getByRole('button', { name, exact: true })
}
function byLink(page, name) {
  return page.getByRole('link', { name, exact: true })
}
function byField(page, name) {
  return page.getByPlaceholder(name, { exact: true })
}
async function openPage(size = { width: 1440, height: 900 }, mobile = false, authenticate = true, motion = 'reduce') {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: size,
    hasTouch: mobile,
    reducedMotion: motion,
  })
  context.setDefaultTimeout(5000)
  await context.route('**/*', async (route) => {
    const url = route.request().url()
    if (url.startsWith(base + '/')) return route.continue()
    // Test only the user's explicit handoff to a website. Do not depend on external hosts.
    if (
      ![
        'https://portal.example.org/work',
        'https://github.com/',
        'https://www.baidu.com/s?wd=Starship',
        ...shortcutUrls,
      ].includes(url)
    )
      unexpectedRequests.push(url)
    return route.fulfill({ contentType: 'text/html', body: '<p>Test website</p>' })
  })
  const page = await context.newPage()
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (resp) => {
    if (resp.url() === `${base}/api/ai/chat` && expectedChatErrors.get(page) === resp.status()) {
      expectedChatErrors.delete(page)
      return
    }
    if (resp.status() >= 400 && ![401, 409].includes(resp.status()))
      errors.push(`${resp.url()} ${resp.status()}`)
  })
  if (authenticate) {
    const status = await (await page.request.get(`${base}/api/setup`)).json()
    if (status.needsSetup)
      await page.request.post(`${base}/api/setup`, { data: { password: 'browser-test-password' } })
    else await page.request.post(`${base}/api/session`, { data: { password: 'browser-test-password' } })
  }
  await page.goto(base)
  return page
}

async function firstSetupFlow() {
  const p = await openPage({ width: 1440, height: 900 }, false, false, 'no-preference')
  await p.getByRole('heading', { name: '设置管理员密码' }).waitFor()
  await capture(p, 'setup', true)
  const fields = p.locator('input[autocomplete="new-password"]')
  await fields.nth(0).fill('browser-test-password')
  let setupWrites = 0
  p.on('request', req => {
    if (req.url() === `${base}/api/setup` && req.method() === 'POST') setupWrites++
  })
  await fields.nth(1).fill('different-test-password')
  await byButton(p, '创建管理员密码').click()
  await p.getByRole('alert').filter({ hasText: '两次输入的密码不一致' }).waitFor()
  assert.equal(setupWrites, 0)
  await fields.nth(1).fill('browser-test-password')
  await p.getByRole('button', { name: '创建管理员密码' }).click()
  await p.locator('.app-shell').waitFor()
  assert.equal(setupWrites, 1)
  await p.goto(`${base}/#/home`)
  await p.locator('.quick-grid').waitFor()
  const canvas = await p.locator('.hero-particles').boundingBox()
  assert.ok(canvas)
  await p.mouse.move(canvas.x + canvas.width * .56, canvas.y + canvas.height * .62)
  await p.waitForTimeout(420)
  await capture(p, 'home')
  await p.goto(`${base}/#/manage/ai`)
  await p.locator('.manage').waitFor()
  await p.getByLabel('服务地址').fill('https://api.openai.com/v1')
  await p.getByLabel('模型名称').fill('browser-test-model')
  await p.getByLabel('API 密钥').fill('test-key-123456')
  const [saved] = await Promise.all([
    p.waitForResponse((response) => response.url().endsWith('/api/ai-config') && response.request().method() === 'PUT'),
    p.getByRole('button', { name: '保存 AI 配置' }).click(),
  ])
  const savedState = await saved.json()
  assert.equal(savedState.aiConfig.hasKey, true)
  assert.equal(savedState.aiConfig.keyHint, '••••3456')
  assert.equal(JSON.stringify(savedState).includes('test-key-123456'), false)
  assert.equal(savedState.aiConfig.vision, false)
  await capture(p, 'admin-ai', true)
  await p.getByLabel('服务地址').fill('https://second.invalid/v1')
  await p.getByText(/服务商域名已更换/).waitFor()
  assert.ok(await p.getByLabel('API 密钥').evaluate(el => el.required && !el.value))
  await p.getByRole('checkbox', { name: '清除当前密钥', exact: true }).check()
  assert.ok(await p.getByLabel('API 密钥').isDisabled())
  await p.request.put(`${base}/api/ai-config`, {
    data: { baseUrl: 'https://api.openai.com/v1', model: 'browser-test-model', clearKey: true },
  })
  await p.context().close()
}

async function route(page, path) {
  await page.goto(base + '/#/' + path)
  await page.waitForFunction((path) => location.hash === '#/' + path, path)
}
async function mutation(page, path, action) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (resp) => resp.url().startsWith(`${base}/api/${path}`) && resp.request().method() !== 'GET',
    ),
    action(),
  ])
  assert.ok(response.ok(), `${response.url()} ${response.status()}`)
  return response.json()
}
async function mainFlow() {
  const p = await openPage()
  const button = (name) => byButton(p, name)
  const link = (name) => byLink(p, name)
  const siteLink = (name) => p.locator('.site-main').filter({ has: p.getByText(name, { exact: true }) })
  const modal = p.getByRole('dialog')
  const modalDone = () => modal.waitFor({ state: 'hidden' })
  const state = async () => await (await p.request.get(base + '/api/state')).json()
  const nav = (path) => route(p, path)
  await p.locator('.quick-grid').waitFor()
  await p.evaluate(() => document.fonts.ready)
  const initial = await state()
  assert.equal(await p.locator('.quick-grid a').count(), initial.shortcuts.length)
  const previews = await p.locator('.home-section .site-main').evaluateAll(nodes => nodes.map(a => a.href))
  assert.ok(previews.length > 0 && previews.length <= initial.categories.length * 4)
  assert.ok(!previews.some(url => shortcutUrls.includes(url)), 'Pinned shortcuts must not repeat in previews')
  assert.equal(await p.locator('.categories a').count(), initial.categories.length)
  assert.ok(await p.evaluate(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0)))
  await button('折叠侧边栏').click()
  await p.locator('.app-shell.compact').waitFor()
  await button('展开侧边栏').click()
  console.log('✓ 首页、图标与折叠导航')

  await p.keyboard.press('Control+k')
  const input = p.locator('#home-search')
  assert.ok(await input.evaluate((el) => el === document.activeElement))
  await input.fill('yuque')
  await p.locator('.suggestion').first().waitFor()
  assert.equal(await p.locator('.suggestion b').first().innerText(), '语雀')
  await input.fill('git')
  await input.press('ArrowDown')
  assert.equal(await p.locator('.suggestion[aria-selected="true"] b').innerText(), 'GitHub')
  const [github] = await Promise.all([p.context().waitForEvent('page'), input.press('Enter')])
  await github.waitForURL('https://github.com/')
  await github.close()
  await input.fill('git')
  await input.press('Enter')
  await p.waitForURL('**/#/search/git')
  await p.locator('.collection').waitFor()
  const matches = await p.locator('.site-main').evaluateAll(nodes => nodes.map(a => a.href))
  assert.ok(matches.includes('https://github.com/') && matches.includes('https://gitee.com/'))
  await mutation(p, 'preferences', () => button('列表视图').click())
  await p.locator('.list-view').waitFor()
  await mutation(p, 'preferences', () => button('网格视图').click())
  await p.keyboard.press('Control+k')
  await p.locator('#dialog-search').waitFor()
  await p.keyboard.press('Escape')
  await modalDone()
  await link('导航首页').click()
  await p.getByRole('button', { name: /切换搜索引擎/ }).click()
  await mutation(p, 'preferences', () => button('百度').click())
  await input.fill('Starship')
  const [external] = await Promise.all([p.context().waitForEvent('page'), input.press('Enter')])
  await external.waitForURL('https://www.baidu.com/s?wd=Starship')
  await external.close()
  await p.getByRole('button', { name: /切换搜索引擎/ }).click()
  await mutation(p, 'preferences', () => button('站内搜索').click())
  await p.keyboard.press('Escape')
  console.log('✓ 站内搜索、键盘操作、视图、外部搜索')

  await button('编辑').click()
  const drag = button('拖动 飞书 排序')
  await drag.focus()
  await drag.press('Space')
  await modal.locator('.dragging').waitFor()
  await p.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  await p.keyboard.press('ArrowRight')
  await p.waitForFunction(
    () =>
      document.querySelector('.dragging')?.getBoundingClientRect().x >
      document.querySelectorAll('.pinned')[1]?.getBoundingClientRect().x - 10,
  )
  await p.keyboard.press('Space')
  await modal.locator('.dragging').waitFor({ state: 'hidden' })
  await byField(modal, '搜索应用或网址').fill('wps')
  await byButton(modal, 'WPS Office').click()
  const afterOrder = await mutation(p, 'shortcuts', () => byButton(modal, '保存').click())
  await modalDone()
  assert.equal(afterOrder.shortcuts.length, initial.shortcuts.length + 1)
  assert.equal(afterOrder.shortcuts.at(-1), 'wps')
  assert.deepEqual(afterOrder.shortcuts.slice(0, 2), initial.shortcuts.slice(0, 2).reverse())
  console.log('✓ 快捷访问增补与键盘排序')

  await button('添加快捷访问').click()
  await button('移除 WPS Office').click()
  await button('添加新网址').click()
  await byButton(modal, '取消').click()
  await modal.getByText('编辑快捷访问').waitFor()
  assert.equal(await modal.locator('.pinned').count(), initial.shortcuts.length)
  const first = await modal.locator('.drag-handle').nth(0).boundingBox()
  const second = await modal.locator('.drag-handle').nth(1).boundingBox()
  await p.mouse.move(first.x + 16, first.y + 16)
  await p.mouse.down()
  await p.mouse.move(first.x + 30, first.y + 16)
  await modal.locator('.dragging').waitFor()
  await p.mouse.move(second.x + 25, second.y + 16, { steps: 10 })
  await p.mouse.up()
  await modal.locator('.pinned').first().getByText('飞书').waitFor()
  // dnd-kit suppresses the click after a drag for 50ms.
  await button('添加新网址').click({ delay: 85 })
  await byField(p, '例如：内部知识库').fill('私人快捷网址')
  await byField(p, 'https://example.com').fill('start.example.org')
  await mutation(p, 'links', () => button('确认添加').click())
  await modal.locator('.selected-apps').getByText('私人快捷网址').waitFor()
  await mutation(p, 'shortcuts', () => byButton(modal, '保存').click())
  await modalDone()
  await p.locator('.quick-grid').getByText('私人快捷网址').waitFor()
  console.log('✓ 鼠标拖动排序、保留草稿与新建快捷网址')

  await button('添加网址').click()
  await byButton(modal, '个人网址').click()
  await byField(p, '例如：内部知识库').fill('测试工作台')
  await byField(p, 'https://example.com').fill('portal.example.org/work')
  await byField(p, '简单描述用途，便于查找').fill('内部办公')
  await byField(p, '多个关键词用空格分隔').fill('测试词条')
  await button('图标颜色 青绿').click()
  const added = await mutation(p, 'links', () => button('确认添加').click())
  const site = added.links.find((s) => s.name === '测试工作台')
  assert.equal(site.personal, 1)
  assert.equal(site.url, 'https://portal.example.org/work')
  await mutation(p, 'favorites', () => button('收藏 测试工作台').click())
  await p.reload()
  await button('取消收藏 测试工作台').waitFor()
  await link('我的收藏').click()
  await siteLink('测试工作台').waitFor()
  await button('测试工作台 更多操作').click()
  await mutation(p, 'shortcuts', () => button('添加到快捷访问').click())
  await button('测试工作台 更多操作').click()
  await button('编辑网址').click()
  await byField(p, '例如：内部知识库').fill('资料中心')
  await mutation(p, 'links/', () => button('保存修改').click())
  await modalDone()
  const [opened] = await Promise.all([
    p.context().waitForEvent('page'),
    mutation(p, 'visits/', () => siteLink('资料中心').click()),
  ])
  await opened.waitForURL(site.url)
  await opened.close()
  await link('最近访问').click()
  await siteLink('资料中心').waitFor()
  await button('清空记录').click()
  await mutation(p, 'visits', () => byButton(modal, '清空').click())
  await modalDone()
  assert.equal((await state()).visits.length, 0)
  await link('导航首页').click()
  await p.locator('.quick-grid').getByText('资料中心').waitFor()
  console.log('✓ 个人网址、改名、收藏、持久化、快捷访问、打开目标和历史清理')

  await button('消息通知').click()
  await mutation(p, 'reads', () => button('全部已读').click())
  await button('发布公告').click()
  await byField(p, '输入公告标题').fill('团队研讨会')
  await byField(p, '输入公告内容').fill('周四上午九点见。')
  await mutation(p, 'notices', () => byButton(modal, '发布公告').click())
  await modalDone()
  await link('导航管理').click()
  await button('下一页').click()
  await button('上一页').click()
  await link('分类管理').click()
  await button('添加分类').click()
  await byField(p, '例如：内部系统').fill('测试部门')
  await byButton(modal, '团队').click()
  await mutation(p, 'categories', () => byButton(modal, '保存').click())
  await modalDone()
  await mutation(p, 'order', () => button('上移 测试部门').click())
  await button('编辑 测试部门').click()
  await byField(p, '例如：内部系统').fill('部门入口')
  await mutation(p, 'categories', () => byButton(modal, '保存').click())
  await modalDone()
  await link('网址管理').click()
  await button('导入').click()
  const sample = [{ category: '部门入口', name: '部门周报', url: 'https://weekly.example.org/' }]
  await p
    .locator('input[type=file]')
    .setInputFiles({
      name: 'import.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(sample)),
    })
  await mutation(p, 'import', () => button('导入 1 条').click())
  await modalDone()
  const [download] = await Promise.all([p.waitForEvent('download'), button('导出公共网址').click()])
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(exported.links.length, initial.links.filter(link => !link.personal).length + 1)
  assert.ok(!exported.links.some((row) => row.name === '资料中心'))
  await button('删除 部门周报').click()
  await mutation(p, 'links/', () => byButton(modal, '删除').click())
  await modalDone()
  await link('分类管理').click()
  await button('删除 部门入口').click()
  await mutation(p, 'categories/', () => byButton(modal, '删除').click())
  await modalDone()
  await link('操作记录').click()
  await p.getByText('批量导入', { exact: true }).waitFor()
  console.log('✓ 通知、分类增删改、导入导出、操作记录')

  await nav('home')
  await button('打开 AI 工作助手').click()
  await p.getByRole('heading', { name: '尚未配置 AI 密钥' }).waitFor()
  assert.equal(await p.locator('.ai-ready').count(), 0)
  await p.getByLabel('向 AI 提问').fill('帮我找团队协作工具')
  await p.keyboard.press('Enter')
  await p.getByLabel('AI 服务配置说明').waitFor()
  assert.equal(await p.locator('.assistant-message').count(), 0)
  const guide = p.getByRole('link', { name: '完整指南' })
  assert.equal(await guide.getAttribute('href'), '/ai-guide.html')
  const [guidePage] = await Promise.all([
    p.context().waitForEvent('page'),
    guide.click(),
  ])
  await guidePage.waitForLoadState('domcontentloaded')
  assert.equal(new URL(guidePage.url()).pathname, '/ai-guide.html')
  assert.match(await guidePage.title(), /AI 助手使用指南/)
  await guidePage.getByRole('heading', { name: '图片与对话' }).waitFor()
  assert.ok(await guidePage.evaluate(async () => {
    const figures = [...document.querySelectorAll('figure')]
    await Promise.all([...document.images].map(img => { img.loading = 'eager'; return img.decode() }))
    return figures.length > 0 && figures.every(figure => {
      const img = figure.querySelector('img')
      return img?.alt && img.naturalWidth > 0 && figure.querySelector('figcaption')?.textContent.trim() &&
        figure.closest('.lesson')?.querySelector('ol li')
    }) && [...document.querySelectorAll('.toc a')].every(link => document.querySelector(link.hash))
  }))
  for (const [width, height] of [[1440, 900], [844, 390], [390, 844], [320, 650]]) {
    await guidePage.setViewportSize({ width, height })
    assert.ok(await guidePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await capture(guidePage, 'guide-320')
  await guidePage.close()
  await button('关闭').click()
  await modalDone()

  await p.route('**/api/ai/status', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ ready: true, provider: '测试服务', model: 'browser-test', reason: null }),
  }))
  await p.route('**/api/ai/chat', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream; charset=utf-8',
    body: `data: ${JSON.stringify({ text: '模拟流式回复已到达' })}\n\ndata: {"done":true}\n\n`,
  }))
  await button('打开 AI 工作助手').click()
  await p.locator('.ai-ready').waitFor()
  assert.ok(await button('添加图片').isDisabled())
  await p.getByText('已配置 · 仅文字').waitFor()
  await p.locator('.assistant-prompts button').first().click()
  await p.keyboard.press('Enter')
  await p.getByText('模拟流式回复已到达').waitFor()
  assert.equal(await p.locator('.assistant-message').count(), 2)
  await button('清空对话').click()
  await p.getByRole('heading', { name: '今天想解决什么问题？' }).waitFor()
  assert.ok(await p.getByLabel('向 AI 提问').evaluate(el => el === document.activeElement))
  await p.unroute('**/api/ai/status')
  await p.unroute('**/api/ai/chat')
  await button('关闭').click()
  await modalDone()
  console.log('✓ AI 配置提示、指南链接、SSE 回复与清空对话')

  await link('偏好设置').first().click()
  await p.getByLabel('昵称', { exact: true }).fill('测试用户')
  await p.getByLabel('企业名称', { exact: true }).fill('本地验收')
  await mutation(p, 'profile', () => button('保存资料').click())
  await mutation(p, 'preferences', () => button('深色').click())
  await p.reload()
  await p.locator('html[data-theme=dark]').waitFor()
  assert.equal(await p.getByLabel('企业名称', { exact: true }).inputValue(), '本地验收')
  await mutation(p, 'preferences', () => button('浅色').click())
  await p.context().close()
}

async function layoutFlow() {
  const p = await openPage({ width: 390, height: 844 }, true)
  await p.locator('.quick-card').first().waitFor()
  const sizes = [
    [320, 600],
    [360, 740],
    [375, 812],
    [390, 844],
    [430, 930],
    [540, 800],
    [768, 1024],
    [844, 390],
    [900, 740],
    [1024, 768],
    [1152, 720],
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
  ]
  for (const [width, height] of sizes) {
    await p.setViewportSize({ width, height })
    await p.evaluate(() => document.fonts.ready)
    const sizes = await p.evaluate(() => {
      const nav = document.querySelector('.nav-scroll')
      return {
        width: document.documentElement.scrollWidth,
        fitsNav: nav.scrollHeight <= nav.clientHeight,
        overflow: [...document.querySelectorAll('.site-card,.quick-card,.hero,.topbar')].some(
          (item) => item.getBoundingClientRect().right > innerWidth + 1,
        ),
      }
    })
    assert.ok(sizes.width <= width && !sizes.overflow, `Overflow at ${width}x${height}`)
    if ([320, 390, 844, 1440].includes(width)) await capture(p, `home-${width}`)
    if (width > 900 && height >= 720) assert.ok(sizes.fitsNav, `Check sidebar at ${height}`)
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await byButton(p, '打开菜单').tap()
  await byLink(p, '办公协作').tap()
  await p.locator('.collection').waitFor()
  await byButton(p, '添加网址').tap()
  const box = await p.getByRole('dialog').boundingBox()
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390)
  await byButton(p, '取消').tap()
  await byButton(p, '收藏 腾讯文档').tap()
  await byButton(p, '取消收藏 腾讯文档').waitFor()
  await byButton(p, '打开菜单').tap()
  await byLink(p, '导航首页').tap()
  await byButton(p, '编辑').tap()
  await byButton(p, '移除 飞书').tap()
  await byButton(p, '取消').tap()
  assert.equal(await p.locator('.quick-grid a').count(), defaultShortcuts.length)
  await p.context().close()
  console.log(`✓ ${sizes.length} 种视口布局及触控操作`)
}

// Draw a tiny, valid image without relying on user files or the OS clipboard.
async function testPicture(page, format = 'png') {
  const data = await page.evaluate((type) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 96
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#2959c8'
    ctx.beginPath()
    ctx.roundRect(0, 0, 96, 96, 24)
    ctx.fill()
    ctx.fillStyle = 'white'
    ctx.fill(new Path2D('M48 12L56 40L84 48L56 56L48 84L40 56L12 48L40 40Z'))
    return canvas.toDataURL(`image/${type}`).split(',')[1]
  }, format)
  return { name: `star.${format}`, mimeType: `image/${format}`, buffer: Buffer.from(data, 'base64') }
}

async function brandFlow() {
  const p = await openPage()
  const guest = await openPage({ width: 390, height: 844 }, false, false)
  await guest.getByRole('heading', { name: '管理员登录' }).waitFor()
  const guestPassword = guest.getByLabel('密码', { exact: true })
  await guestPassword.fill('unsent-local-draft')
  const button = (name) => byButton(p, name)
  const title = '海岸书签 · 个人工具箱'
  await route(p, 'manage/brand')
  await p.getByLabel('站点标题').fill(title)
  const logo = p.getByLabel('选择站点 Logo')
  await logo.setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') })
  await p.getByRole('alert').filter({ hasText: 'PNG' }).waitFor()
  await logo.setInputFiles(await testPicture(p))
  await button('移除站点 Logo').waitFor()
  await p.getByLabel('选择标签页图标').setInputFiles(await testPicture(p, 'webp'))
  await button('移除标签页图标').waitFor()
  const saved = await mutation(p, 'brand', () => button('保存品牌').click())
  assert.equal(saved.brand.title, title)
  assert.equal(await p.locator('.brand-preview strong').evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)')
  await p.waitForFunction((brand) => document.title === `导航管理 · ${brand.title}` &&
    document.querySelector('.brand span').textContent === brand.title &&
    document.querySelector('link[rel=icon]').getAttribute('href') === brand.favicon, saved.brand)
  await capture(p, 'brand', true)
  await guest.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await guest.waitForFunction(brand => document.title === brand.title &&
    document.querySelector('.auth-card .brand img')?.getAttribute('src') === brand.logo &&
    document.querySelector('link[rel=icon]')?.getAttribute('href') === brand.favicon, saved.brand)
  assert.equal(await guestPassword.inputValue(), 'unsent-local-draft')
  await guest.context().close()
  await p.reload()
  await p.locator('.brand img').evaluate(img => img.decode())
  assert.equal(await p.locator('.topbar .brand img').getAttribute('src'), saved.brand.logo)
  for (const [width, height] of [[320, 650], [390, 844], [844, 390], [1440, 900]]) {
    await p.setViewportSize({ width, height })
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector('.topbar .brand').getBoundingClientRect().right <= document.querySelector('.top-tools').getBoundingClientRect().left))
    if (width === 320) await capture(p, 'brand-320', true)
  }
  await p.request.delete(`${base}/api/session`, { data: {} })
  await p.reload()
  await p.getByRole('heading', { name: '管理员登录' }).waitFor()
  await p.waitForFunction(brand => document.title === brand.title &&
    document.querySelector('.auth-card .brand img')?.getAttribute('src') === brand.logo &&
    document.querySelector('link[rel=icon]')?.getAttribute('href') === brand.favicon, saved.brand)
  await capture(p, 'login-brand')
  await p.getByLabel('密码', { exact: true }).fill('browser-test-password')
  await button('登录').click()
  await p.locator('.manage').waitFor()
  await button('移除标签页图标').click()
  await mutation(p, 'brand', () => button('保存品牌').click())
  await p.waitForFunction(logo => document.querySelector('link[rel=icon]').getAttribute('href') === logo, saved.brand.logo)
  await button('恢复默认').click()
  await mutation(p, 'brand', () => button('保存品牌').click())
  await p.waitForFunction(() => document.title === '导航管理 · 星舟导航' &&
    document.querySelector('link[rel=icon]').getAttribute('href') === '/favicon.svg')
  await p.context().close()
  console.log('✓ 管理员品牌上传、刷新、登录页、标签页图标回退与恢复默认')
}

async function settingsConflictFlow() {
  const a = await openPage()
  const b = await a.context().newPage()
  await b.goto(`${base}/#/manage/brand`)
  await route(a, 'manage/brand')
  const title = page => page.getByLabel('站点标题')
  await title(b).waitFor()
  await title(a).fill('另一页面的新标题')
  await mutation(a, 'brand', () => byButton(a, '保存品牌').click())
  await b.waitForFunction(() => document.querySelector('.site-settings input').value === '另一页面的新标题')
  await title(b).fill('未提交的本地草稿')
  await title(a).fill('当前有效标题')
  await mutation(a, 'brand', () => byButton(a, '保存品牌').click())
  await b.getByRole('alert').filter({ hasText: '其他页面' }).waitFor()
  assert.equal(await title(b).inputValue(), '未提交的本地草稿')
  assert.ok(await byButton(b, '保存品牌').isDisabled())
  await byButton(b, '放弃草稿并载入最新设置').click()
  assert.equal(await title(b).inputValue(), '当前有效标题')
  await byButton(a, '恢复默认').click()
  await mutation(a, 'brand', () => byButton(a, '保存品牌').click())

  await route(a, 'manage/ai')
  await route(b, 'manage/ai')
  const model = page => page.getByLabel('模型名称')
  const vision = page => page.getByLabel('启用图片输入')
  await model(b).waitFor()
  await model(a).fill('demo-vision')
  await vision(a).check()
  await mutation(a, 'ai-config', () => byButton(a, '保存 AI 配置').click())
  await b.waitForFunction(() => document.querySelector('.vision-setting input').checked)
  assert.equal(await model(b).inputValue(), 'demo-vision')
  await model(b).fill('local-model-draft')
  await model(a).fill('demo-text')
  await mutation(a, 'ai-config', () => byButton(a, '保存 AI 配置').click())
  await b.getByRole('alert').filter({ hasText: '其他页面' }).waitFor()
  assert.equal(await model(b).inputValue(), 'local-model-draft')
  assert.ok(await byButton(b, '保存 AI 配置').isDisabled())
  await byButton(b, '放弃草稿并载入最新设置').click()
  assert.equal(await model(b).inputValue(), 'demo-text')
  assert.ok(!await vision(b).isChecked())
  const latest = await (await a.request.get(`${base}/api/state`)).json()
  assert.equal(latest.brand.title, '星舟导航')
  assert.equal(latest.aiConfig.model, 'demo-text')
  assert.equal(latest.aiConfig.vision, false)
  await a.context().close()
  console.log('✓ 未编辑的品牌和 AI 设置同步，冲突草稿保留且不能覆盖新版本')
}

async function assistantFlow() {
  const p = await openPage()
  const button = name => byButton(p, name)
  const input = p.getByLabel('向 AI 提问')
  const focused = (locator) => locator.evaluate(el => document.activeElement === el)
  const model = 'model-' + 'long'.repeat(22)
  await route(p, 'manage/ai')
  await p.getByLabel('服务地址').fill('https://mock.invalid/v1')
  const toggle = p.getByLabel('启用图片输入')
  await toggle.check()
  await p.getByLabel('模型名称').fill(model)
  assert.ok(!await toggle.isChecked())
  await toggle.check()
  await p.getByLabel('API 密钥').fill('offline-browser-fixture')
  const saved = await mutation(p, 'ai-config', () => button('保存 AI 配置').click())
  assert.ok(saved.aiConfig.vision && saved.aiConfig.hasKey)
  await route(p, 'home')
  const unlock = Promise.withResolvers()
  await p.route('**/api/ai/status', async route => { await unlock.promise; await route.continue() }, { times: 1 })
  await button('打开 AI 工作助手').click()
  await p.getByText('正在读取配置').waitFor()
  assert.ok(await focused(input))
  await input.fill('待发送的草稿')
  assert.ok(await button('发送问题').isDisabled())
  await input.press('Enter')
  assert.ok(await focused(input))
  assert.equal(await p.locator('#assistant-help,.assistant-turn').count(), 0)
  assert.equal(await input.inputValue(), '待发送的草稿')
  unlock.resolve()
  await p.getByText('已配置 · 图文').waitFor()
  await button('AI 使用说明').click()
  await p.getByLabel('AI 服务配置说明').press('Shift+Tab')
  assert.ok(await p.evaluate(() => !!document.activeElement.closest('.modal-head')))
  await p.keyboard.press('Escape')
  assert.ok(await focused(input))
  assert.equal(await input.inputValue(), '待发送的草稿')
  assert.equal(await p.locator('#assistant-help').count(), 0)
  await button('清空对话').click()
  assert.ok(await focused(input))
  await button('AI 使用说明').click()
  await p.getByLabel('AI 服务配置说明').press('Escape')
  assert.ok(await focused(input))
  await capture(p, 'ai-desktop')

  const file = p.getByLabel('选择图片')
  const png = await testPicture(p)
  const jpeg = await testPicture(p, 'jpeg')
  await file.setInputFiles([png, png, png])
  await p.getByText(/每次最多添加 2 张/).waitFor()
  await file.setInputFiles({ ...png, buffer: Buffer.alloc(2 * 1024 * 1024 + 1) })
  await p.getByText(/单张图片不能超过/).waitFor()
  await file.setInputFiles({ name: 'wrong.txt', mimeType: 'text/plain', buffer: Buffer.from('file') })
  await p.getByText(/请选择 PNG/).waitFor()
  await file.setInputFiles({ ...png, buffer: Buffer.from('wrong') })
  await p.getByText(/图片无法打开/).waitFor()
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), button('添加图片').click()])
  await picker.setFiles(png)
  await button('移除图片 1').waitFor()
  await input.evaluate((el, data) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([Uint8Array.from(data)], 'paste.jpeg', { type: 'image/jpeg' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, [...jpeg.buffer])
  await button('移除图片 2').waitFor()
  assert.ok(await button('添加图片').isDisabled())
  assert.equal(await p.locator('.assistant-prompts').count(), 0)
  await button('移除图片 1').click()
  assert.ok(await focused(input))
  assert.equal(await p.locator('.attachment img').getAttribute('alt'), 'paste.jpeg')
  await input.fill('请描述图中的标志')
  await input.press('Shift+Enter')
  assert.ok((await input.inputValue()).endsWith('\n'))
  await p.keyboard.insertText('并说明颜色。')
  await input.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  assert.equal(await p.locator('.assistant-turn').count(), 0)
  for (const [width, height] of [[320, 620], [390, 844], [1440, 900], [844, 390]]) {
    await p.setViewportSize({ width, height })
    assert.ok(await p.evaluate(() => {
      const dialog = document.querySelector('.ai-dialog')
      const controls = dialog.querySelectorAll('.modal-head button,.composer-row button,textarea,.attachment button')
      return document.documentElement.scrollWidth <= innerWidth && dialog.scrollWidth <= dialog.clientWidth + 1 &&
        [...controls].every(el => {
          const rect = el.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && rect.top >= 0 &&
            el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
        })
    }), `AI controls are clipped at ${width}x${height}`)
    await capture(p, `attachments-${width}`)
    await button('AI 使用说明').click()
    await p.getByLabel('AI 服务配置说明').waitFor()
    assert.ok(await p.locator('.ai-config').evaluate(el => el.clientHeight > 60 && el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await input.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
    await p.getByRole('link', { name: '完整指南' }).scrollIntoViewIfNeeded()
    await capture(p, `help-${width}`)
    await button('关闭配置说明').click()
    assert.ok(await focused(input))
  }

  const calls = []
  const delta = text => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`
  const sse = body => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  const answer = text => sse(`${delta(text)}data: [DONE]\n\n`)
  let reply = () => sse(delta('已收到第一段') + 'data: {"error":{"status":429}}\n\n')
  provider = async (url, init) => {
    assert.equal(url, 'https://mock.invalid/v1/chat/completions')
    calls.push(JSON.parse(init.body))
    return reply(init.signal)
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await input.press('Enter')
  await p.getByText('已收到第一段').waitFor()
  await p.getByRole('alert').filter({ hasText: '429' }).waitFor()
  assert.equal(calls[0].messages.at(-1).content[0].text, '请描述图中的标志\n并说明颜色。')
  assert.equal(calls[0].messages.at(-1).content[1].image_url.url, `data:image/jpeg;base64,${jpeg.buffer.toString('base64')}`)
  assert.ok(calls[0].messages[0].content.includes('GitHub'))
  await capture(p, 'ai-partial-error')
  reply = () => answer('图中是一颗白色的四角星。')
  await button('重试').click()
  await p.getByText('图中是一颗白色的四角星。').waitFor()
  assert.equal(await p.locator('.assistant-message.user').count(), 1)
  assert.deepEqual(calls[1], calls[0])
  await capture(p, 'ai-390')
  await p.getByLabel('关联导航').uncheck()
  let finish
  const long = '这是一段用于验证长回复的文字，横屏和竖屏应当产生不同数量的换行。'.repeat(180)
  reply = () => sse(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(delta(long)))
      finish = () => {
        controller.enqueue(new TextEncoder().encode(delta('完成长回复') + 'data: [DONE]\n\n'))
        controller.close()
      }
    },
  }))
  await input.fill('继续说明')
  await input.press('Enter')
  await p.locator('.stream-caret').waitFor()
  assert.ok(!JSON.stringify(calls[2]).includes('data:image/'))
  assert.ok(!calls[2].messages[0].content.includes('GitHub'))
  const scroll = p.locator('.assistant-scroll')
  const rotate = async (width, height) => {
    await p.setViewportSize({ width, height })
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const gap = () => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
  assert.ok(await scroll.evaluate(el => el.scrollTop > 0))
  await scroll.evaluate(el => { el.scrollTop = 0 })
  await button('回到最新').waitFor()
  await rotate(844, 390)
  assert.equal(await scroll.evaluate(el => el.scrollTop), 0)
  assert.ok(await button('回到最新').isVisible())
  finish()
  await p.getByText(/完成长回复/).waitFor()
  assert.equal(await scroll.evaluate(el => el.scrollTop), 0)
  await button('回到最新').click()
  assert.ok(await gap() < 2)
  await rotate(390, 844)
  assert.ok(await gap() < 2, 'A completed reply should remain at the bottom after rotating to portrait')
  assert.ok(!await button('回到最新').isVisible())
  await scroll.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) * .4 })
  await button('回到最新').waitFor()
  await rotate(844, 390)
  assert.ok(await scroll.evaluate(el => Math.abs(el.scrollTop / (el.scrollHeight - el.clientHeight) - .4) < .01))
  await rotate(390, 844)
  assert.ok(await scroll.evaluate(el => Math.abs(el.scrollTop / (el.scrollHeight - el.clientHeight) - .4) < .01))
  await button('回到最新').click()
  await rotate(844, 390)
  assert.ok(await gap() < 2)
  const stopped = Promise.withResolvers()
  reply = signal => sse(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(delta('这段可以停止')))
      signal.addEventListener('abort', () => { stopped.resolve(); controller.error(signal.reason) }, { once: true })
    },
  }))
  await input.fill('停止这一轮')
  await input.press('Enter')
  await p.getByText('这段可以停止').waitFor()
  assert.ok(calls[3].messages.at(-2).content.length <= 4000)
  assert.ok(await button('清空对话').isDisabled())
  await button('停止生成').click()
  await p.getByText('已停止生成').waitFor()
  await Promise.race([stopped.promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Provider cancellation not received')), 3000).unref())])
  assert.ok(await focused(input))
  await button('编辑问题').click()
  assert.equal(await input.inputValue(), '停止这一轮')
  await button('清空对话').click()
  assert.ok(await focused(input))
  reply = () => sse(delta(long + '失败内容不能进入历史') +
    'event: response.failed\ndata: {"status":"failed","code":429}\n\ndata: [DONE]\n\n')
  await input.fill('失败的问题也不应带入下轮')
  await input.press('Enter')
  await p.getByRole('alert').filter({ hasText: '429' }).waitFor()
  assert.ok(await gap() < 2)
  await rotate(390, 844)
  assert.ok(await gap() < 2, 'The latest error should stay in view after rotating to portrait')
  assert.ok(await button('重试').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }))
  reply = () => answer('新问题的回答')
  await input.fill('这是新问题')
  await input.press('Enter')
  await p.getByText('新问题的回答').waitFor()
  assert.deepEqual(calls.at(-1).messages.slice(1), [{ role: 'user', content: '这是新问题' }])
  await button('清空对话').click()
  for (const [status, reason] of [[401, '鉴权失败'], [429, '请求受限'], [502, '服务商响应异常'], [503, '服务未配置'], [504, '请求超时']]) {
    expectedChatErrors.set(p, status)
    await p.route('**/api/ai/chat', route => route.fulfill({ status, json: { error: '模拟故障' } }), { times: 1 })
    await input.fill('测试错误')
    await input.press('Enter')
    await p.getByRole('alert').filter({ hasText: `${reason}（${status}）` }).waitFor()
    assert.ok(!expectedChatErrors.has(p))
    await button('清空对话').click()
  }
  await input.press('Escape')
  await p.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(await focused(button('打开 AI 工作助手')))
  await p.context().close()
  console.log('✓ 图文附件、检查中回车、说明 Esc、IME、SSE 失败隔离、长回复旋屏跟随与手动阅读、停止和焦点恢复')
}

async function screenshotRegressionFlow() {
  const p = await openPage({ width: 1272, height: 630 })
  await route(p, 'settings')
  await mutation(p, 'preferences', () => p.getByRole('switch', { name: '在新标签页打开网址' }).click())
  await route(p, 'home')
  await p.reload()
  const grid = p.locator('.quick-grid')
  await grid.waitFor()
  await p.evaluate(() => document.fonts.ready)
  const before = await grid.boundingBox()
  await p.locator('#home-search').click()
  await p.locator('.suggestion').last().waitFor()
  const opened = await grid.boundingBox()
  assert.ok(before && opened && Math.abs(before.y - opened.y) < 1, 'Opening search must not move shortcuts')
  const rows = p.locator('.suggestion')
  const expected = shortcutUrls.slice(0, 5)
  assert.equal(await rows.count(), expected.length)
  for (let i = 0; i < expected.length; i++) {
    const row = rows.nth(i)
    const box = await row.boundingBox()
    assert.ok(box && box.y >= 0 && box.y + box.height <= 630)
    const hit = await p.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)
      return !!target?.closest('.suggestion')
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    assert.ok(hit, `Search suggestion ${i + 1} must be the topmost click target`)
    const name = await row.locator('b').innerText()
    const [page] = await Promise.all([
      p.waitForURL(expected[i]).then(() => p.url()),
      p.mouse.click(box.x + box.width / 2, box.y + box.height / 2),
    ])
    assert.equal(page, expected[i])
    assert.ok(name)
    await p.goto(base)
    await p.locator('#home-search').click()
    await rows.first().waitFor()
  }
  await p.keyboard.press('Escape')
  const closed = await grid.boundingBox()
  assert.ok(before && closed && Math.abs(before.y - closed.y) < 1, 'Closing search must not move shortcuts')
  await route(p, 'settings')
  await mutation(p, 'preferences', () => p.getByRole('switch', { name: '在新标签页打开网址' }).click())
  await p.context().close()
  console.log('✓ 原截图比例下搜索结果无遮挡，可逐条鼠标打开，布局不跳动')
}
try {
  const options = process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}
  browser = await chromium.launch({ headless: true, ...options })
  await firstSetupFlow()
  await screenshotRegressionFlow()
  await layoutFlow()
  await mainFlow()
  await brandFlow()
  await settingsConflictFlow()
  await assistantFlow()
  assert.deepEqual(errors, [])
  assert.deepEqual(unexpectedRequests, [])
  console.log('✓ All browser checks passed')
} catch (error) {
  console.error('Browser errors:', errors)
  throw error
} finally {
  await browser?.close()
  server.close()
}
