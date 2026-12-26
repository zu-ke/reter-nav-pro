import { once } from 'node:events'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { makeServer } from '../server/index.mjs'

const calls = []
const errors = []
const id = 'gpt-5.4'
const models = [id, 'gemini-2.5-flash', 'deepseek-chat', 'claude-sonnet-4-6', 'glm-5', 'MiniMax-M3',
  'qwen3.5-plus', 'kimi-k2.5', 'gpt-4o', `gpt-5.4-${'long'.repeat(26)}`]
const markdown = `## 标题

**重点**、~~删除~~与 [链接](https://example.org)。

| 工具 | 描述 |
| --- | --- |
| A | 示例 |

- [x] 完成

\`\`\`js
const total = 2 + 2
\`\`\`

公式 $x^2$。<script>window.__bad=true</script>

[不安全](javascript:alert(1))`
let mode = 'normal'
const frame = data => `data: ${JSON.stringify(data)}\n\n`
let modelRequests = 0
const fetcher = async (url, init) => {
  if (url.endsWith('/models')) {
    modelRequests++
    if (mode === 'invalid') return Response.json({ error: { message: 'sensitive-detail' } }, { status: 401 })
    return Response.json({ data: models.map(id => ({ id })) })
  }
  const body = JSON.parse(init.body)
  calls.push({ url, body })
  if (mode === 'fail') return Response.json({ error: { message: 'sensitive-detail' } }, { status: 429 })
  if (!body.stream) return Response.json({ status: 'completed', output: [
    { type: 'reasoning', summary: [{ type: 'summary_text', text: '思考摘要' }] },
    { type: 'message', content: [{ type: 'output_text', text: markdown, annotations: [
      { type: 'url_citation', url: 'https://example.org/source', title: '来源例子' },
    ] }] },
  ] })
  const type = { 'Content-Type': 'text/event-stream' }
  const start = frame({ type: 'response.reasoning_summary_text.delta', delta: '正在思考' }) +
    frame({ type: 'response.output_text.delta', delta: '## 已生成\n' })
  if (mode === 'wait') return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(start))
    init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
  } }), { headers: type })
  if (mode === 'partial') return new Response(start + frame({ type: 'response.failed' }), { headers: type })
  return new Response(start + frame({ type: 'response.output_text.delta', delta:
    mode === 'long' ? '这是很长的回答。\n\n'.repeat(120) : markdown }) + frame({ type: 'response.completed' }), { headers: type })
}
const server = await makeServer({ staticDir: resolve(process.env.STARSHIP_UI_DIST || 'dist'), fetcher })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}`
let browser
const screenshotPath = process.env.STARSHIP_UI_SCREENSHOTS
async function capture(page, name) {
  if (screenshotPath) await page.screenshot({ path: join(screenshotPath, `${name}.png`), animations: 'disabled' })
}
const image = {
  name: 'sample.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
}
const md = { name: '工作记录.md', mimeType: 'text/markdown', buffer: Buffer.from('# 测试文档') }
async function run() {
  browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) })
  const context = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  context.setDefaultTimeout(6500)
  await context.route('**/*', route => {
    if (route.request().url().startsWith(base + '/')) return route.continue()
    errors.push('unexpected external request')
    return route.abort()
  })
  const p = await context.newPage()
  p.on('pageerror', e => errors.push(e.message))
  const button = name => p.getByRole('button', { name, exact: true })
  const field = name => name.startsWith('思考') ? p.getByRole('combobox', { name, exact: true }) : p.getByLabel(name, { exact: true })
  const area = p.locator('.assistant-composer textarea')
  const waitForTurn = async () => {
    await p.locator('.assistant-turn').last().locator('.assistant-message.assistant .chat-markdown').last().waitFor()
    await button('停止生成').waitFor({ state: 'hidden' })
  }
  const chat = async () => {
    await p.locator('.ai-trigger').click()
    await p.locator('.ai-model').waitFor()
  }
  const saveOption = async action => {
    const [response] = await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/ai/options')), action()])
    assert.equal(response.status(), 200)
    await p.waitForFunction(() => !document.querySelector('.chat-mode')?.textContent.includes('保存中'))
  }
  await p.request.post(`${base}/api/setup`, { data: { password: 'isolated-browser-test' } })
  await p.goto(`${base}/#/manage/ai`)
  await field('基础 URL').fill('https://mock.invalid/v1')
  mode = 'invalid'
  await field('API 令牌').fill('fake-token-browser')
  await p.getByText(/令牌无效/).waitFor()
  assert.ok(!(await p.locator('body').textContent()).includes('sensitive-detail'))
  mode = 'normal'
  await button('刷新模型').click()
  await field('筛选模型').fill('gpt-5')
  assert.equal(await p.locator('.ai-select option').count(), 3)
  await field('模型').selectOption(id)
  await capture(p, 'ai-service')
  const [save] = await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/ai-config')), button('保存 AI 配置').click()])
  assert.ok(!(await save.text()).includes('fake-token-browser'))
  assert.equal(save.status(), 200)
  await p.waitForFunction(() => document.querySelector('.ai-service input[type=password]')?.value === '')
  await chat()
  await capture(p, 'chat-empty')
  await saveOption(() => button('联网搜索').click())
  await button('对话设置').click()
  await saveOption(() => field('思考类型').selectOption('enabled'))
  await saveOption(() => field('思考程度').selectOption('high'))
  await saveOption(() => field('流式输出').uncheck())
  await saveOption(() => field('关联导航').check())
  await capture(p, 'chat-options')
  await p.keyboard.press('Escape')
  await area.fill('文档和图片')
  await field('选择附件').setInputFiles([md, image, image, image])
  await p.locator('.attachment-strip .attachment').last().waitFor()
  assert.equal(await p.locator('.attachment-strip .attachment').count(), 4)
  await button('发送').click()
  await waitForTurn()
  assert.equal(calls.at(-1).url, 'https://mock.invalid/v1/responses')
  const first = calls.at(-1).body
  assert.equal(first.stream, false)
  assert.equal(first.tools[0].type, 'web_search')
  assert.equal(first.reasoning.effort, 'high')
  assert.match(first.instructions, /当前导航目录/)
  assert.equal(first.input[0].content.length, 5)
  assert.match(first.input[0].content[1].text, /工作记录/)
  assert.equal(await p.locator('.chat-thought[open]').count(), 0)
  await p.locator('summary').first().click()
  await p.getByText('思考摘要', { exact: true }).waitFor()
  for (const selector of ['.md-table td', '.chat-markdown strong', '.chat-markdown del', '.md-code .hljs', '.chat-markdown .katex', '.answer-sources a'])
    await p.locator(selector).first().waitFor({ state: 'attached' })
  assert.equal(await p.locator('.chat-markdown script,.chat-markdown a[href^="javascript:"]').count(), 0)
  assert.ok(!await p.evaluate(() => window.__bad))
  await capture(p, 'chat-markdown')
  const clipboard = () => p.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))
  await button('复制代码').click()
  assert.equal(await clipboard(), 'const total = 2 + 2')
  await button('复制回答').click()
  assert.equal(await clipboard(), markdown)
  await button('复制问题').click()
  assert.equal(await clipboard(), '文档和图片')
  await button('回填问题').click()
  assert.equal(await area.inputValue(), '文档和图片')
  assert.equal(await p.locator('.attachment-strip .attachment').count(), 4)
  await button('重试').click()
  await waitForTurn()
  assert.deepEqual(calls.at(-1).body, first)
  assert.equal(await area.inputValue(), '文档和图片')
  await p.reload()
  await chat()
  assert.equal(await button('联网搜索').getAttribute('aria-pressed'), 'true')
  await button('对话设置').click()
  assert.equal(await field('思考程度').inputValue(), 'high')
  assert.ok(!await field('流式输出').isChecked())
  assert.ok(await field('关联导航').isChecked())
  await saveOption(() => field('流式输出').check())
  await saveOption(() => field('关联导航').uncheck())
  await p.keyboard.press('Escape')
  mode = 'wait'
  await area.fill('中止的提问')
  await area.press('Enter')
  await p.getByRole('heading', { name: '已生成' }).waitFor()
  await button('停止生成').click()
  await p.getByText('已停止生成').waitFor()
  mode = 'partial'
  await button('重试').click()
  await p.locator('.assistant-error').waitFor()
  mode = 'fail'
  await button('重试').click()
  await p.locator('.assistant-error').filter({ hasText: '429' }).waitFor()
  mode = 'normal'
  await button('重试').click()
  await waitForTurn()
  await p.locator('.md-table').waitFor()
  assert.equal(calls.at(-1).body.input.length, 1)
  assert.ok(!calls.at(-1).body.instructions.includes('当前导航目录'))
  const sizes = [[1440,900], [1024,768], [768,1024], [430,932], [390,844], [375,667], [320,600], [844,390]]
  for (const [width, height] of sizes) {
    await p.setViewportSize({ width, height })
    await button('对话设置').click()
    await p.locator('.chat-controls').waitFor()
    const overflow = await p.evaluate(() => ['.modal.ai-dialog','.chat-controls','.assistant-composer','.assistant-scroll','.assistant-thread'].filter(selector => {
      const el = document.querySelector(selector)
      const box = el.getBoundingClientRect()
      return el.scrollWidth > el.clientWidth + 1 || box.left < -1 || box.right > innerWidth + 1 ||
        selector !== '.assistant-thread' && (box.top < -1 || box.bottom > innerHeight + 1)
    }))
    assert.deepEqual(overflow, [], `${width} × ${height} ${overflow}`)
    if ([390,844,320].includes(width)) await capture(p, `chat-settings-${width}`)
    await p.keyboard.press('Escape')
    await area.waitFor()
    if (width === 390) await capture(p, 'chat-mobile')
  }
  mode = 'long'
  await area.fill('长内容')
  await button('发送').click()
  await waitForTurn()
  const atBottom = () => p.waitForFunction(() => {
    const el = document.querySelector('.assistant-scroll')
    return el.scrollHeight - el.clientHeight - el.scrollTop < 3
  })
  await atBottom()
  await p.setViewportSize({ width: 390, height: 844 })
  await atBottom()
  await button('清空对话').click()
  assert.equal(await p.locator('.assistant-turn').count(), 0)
  await p.locator('.ai-dialog button[aria-label="关闭"]').click()
  await p.waitForFunction(() => document.querySelectorAll('.ai-select option').length > 8)
  await field('模型').selectOption(models.at(-1))
  await Promise.all([p.waitForResponse(r => r.url().endsWith('/api/ai-config')), button('保存 AI 配置').click()])
  await chat()
  await area.fill('草稿')
  await field('选择附件').setInputFiles([md])
  await p.locator('.attachment-strip .attachment').waitFor()
  const latest = await p.evaluate(async () => (await (await fetch('/api/state')).json()))
  await p.evaluate(async ({ revision }) => {
    const response = await fetch('/api/ai-config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: 'https://new-gateway.invalid/v1', apiKey: 'fake-token-new-gateway',
        model: 'gpt-5.4', revision,
      }),
    })
    if (!response.ok) throw new Error(`config update failed: ${response.status}`)
    new BroadcastChannel('starship-state').postMessage('refresh')
  }, { revision: latest.configRevisions.ai })
  await p.getByRole('alert').filter({ hasText: 'AI 服务已更换' }).waitFor()
  const callsBeforeStaleSubmit = calls.length
  await area.press('Enter')
  await p.waitForTimeout(100)
  assert.equal(calls.length, callsBeforeStaleSubmit)
  assert.ok(await button('发送').isDisabled())
  await button('清除旧草稿和附件').click()
  assert.equal(await p.locator('.attachment-strip .attachment').count(), 0)
  mode = 'normal'
  for (const [blocked, marker] of [
    [/\/assets\/Markdown-[^/]+\.js(?:\?.*)?$/, '标题'],
    [/\/assets\/MathMarkdown-[^/]+\.(?:js|css)(?:\?.*)?$/, '公式'],
  ]) {
    const isolated = await browser.newContext({
      locale: 'zh-CN', viewport: { width: 1000, height: 800 },
      storageState: await context.storageState(),
    })
    const pageErrors = []
    await isolated.route('**/*', route => {
      const url = route.request().url()
      if (url.startsWith(base + '/assets/') && blocked.test(new URL(url).pathname)) return route.abort()
      if (url.startsWith(base + '/')) return route.continue()
      return route.abort()
    })
    const fallbackPage = await isolated.newPage()
    fallbackPage.on('pageerror', error => pageErrors.push(error.message))
    await fallbackPage.goto(`${base}/#/home`)
    await fallbackPage.locator('.ai-trigger').click()
    await fallbackPage.locator('.ai-model').waitFor()
    const fallbackInput = fallbackPage.locator('.assistant-composer textarea')
    await fallbackInput.fill(`验证${marker}资源失败`)
    await fallbackPage.getByRole('button', { name: '发送', exact: true }).click()
    await fallbackPage.locator('.plain-reply').filter({ hasText: marker }).waitFor()
    assert.deepEqual(pageErrors, [])
    await isolated.close()
  }
  assert.ok(await p.locator('.ai-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(modelRequests >= 3)
  assert.deepEqual(errors, [])
  console.log(`✓ AI browser, native settings, persistence, stream / JSON, file and message actions, Markdown and ${sizes.length} viewport sizes`)
}
try { await run() }
catch (e) { console.error(errors); throw e }
finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
