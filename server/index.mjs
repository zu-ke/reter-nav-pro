import { createServer } from 'node:http'
import { mkdirSync, existsSync, statSync, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extname, join, relative, resolve, isAbsolute } from 'node:path'
import { currentUser, handleApi, RequestError, imageData, brandLimits, checkAIRevision, chatOptions } from './api.mjs'
import { aiConfig, aiStatus, streamChat } from './ai.mjs'
import { discoverModels } from './discovery.mjs'
import { maxChatBytes } from './providers.mjs'
import { openDatabase, configRevision } from './database.mjs'
import { createOriginPolicy } from './origin.mjs'
import { seal, unseal } from './secrets.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
const json = (res, code, result) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(result))
}
async function readJson(req, maxBytes = 2_000_000) {
  if (req.method === 'GET') return {}
  if (Number(req.headers['content-length']) > maxBytes) throw new RequestError('请求体过大，请减少内容或压缩图片', 413)
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    throw new RequestError('请求格式不正确', 415)
  let length = 0
  const chunks = []
  for await (const chunk of req) {
    length += chunk.length
    if (length > maxBytes) throw new RequestError('请求体过大，请减少内容或压缩图片', 413)
    chunks.push(chunk)
  }
  try {
    const data = length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    /* Report malformed requests without exposing internal errors. */
  }
  throw new RequestError('请求格式不正确')
}

function staticResponse(req, res, path, dist) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new RequestError('不支持的请求方式', 405)
  const file = resolve(dist, path === '/' ? 'index.html' : `.${path}`)
  const sub = relative(dist, file)
  const type = types[extname(file)]
  if (!type || sub.startsWith('..') || isAbsolute(sub) || !existsSync(file) || !statSync(file).isFile())
    throw new RequestError('资源不存在', 404)
  const cache = path.startsWith('/assets/')
    ? 'public, max-age=31536000, immutable'
    : type.startsWith('text/html')
      ? 'no-cache'
      : 'public, max-age=3600'
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': cache,
    'Content-Length': statSync(file).size,
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
  })
  if (req.method === 'HEAD') res.end()
  else
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res)
}

export async function makeServer({
  file = ':memory:', dev = false, staticDir = dist,
  legacyEnv = file === ':memory:' ? {} : process.env, fetcher = fetch,
  allowedHosts = process.env.STARSHIP_ALLOWED_HOST || '',
} = {}) {
  const checkOrigin = createOriginPolicy(allowedHosts)
  const db = openDatabase(file)
  if (!db.prepare("SELECT 1 FROM app_config WHERE key='ai'").get()) {
    const legacy = aiConfig(legacyEnv)
    if (legacy.apiKey && legacy.model) {
      db.prepare("INSERT INTO app_config (key,value) VALUES ('ai',?)")
        .run(seal(JSON.stringify(legacy), db.secretKey))
    }
  }
  const storedAiConfig = () => {
    try {
      return JSON.parse(unseal(db.prepare("SELECT value FROM app_config WHERE key='ai'").get()?.value || '', db.secretKey))
    } catch {
      return {}
    }
  }
  const discoveries = new Map()
  let vite
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const secure = checkOrigin(req)
      const path = new URL(req.url, 'http://127.0.0.1').pathname
      if (path === '/api/health')
        return json(res, 200, { ok: db.prepare('SELECT 1 AS ok').get().ok === 1, service: 'starship' })
      if (req.method === 'GET' && (path === '/api/brand/logo' || path === '/api/brand/favicon')) {
        const key = path.split('/').at(-1)
        const row = db.prepare('SELECT value FROM app_config WHERE key=?').get(`brand:${key}`)
        if (!row) throw new RequestError('未设置该图标', 404)
        const { mime, bytes } = imageData(row.value, brandLimits[key])
        res.writeHead(200, {
          'Content-Type': mime, 'Content-Length': bytes.length, 'Cache-Control': 'no-cache',
          'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'",
        })
        return res.end(bytes)
      }
      if (path.startsWith('/api/ai/')) {
        const user = currentUser(db, req)
        if (!user) throw new RequestError('请先登录', 401)
        if (user.role !== 'admin') throw new RequestError('仅限管理员操作', 403)
        if (path === '/api/ai/status' && req.method === 'GET') {
          const config = storedAiConfig()
          const details = new URL(req.url, 'http://localhost').searchParams.get('details') === '1'
          const status = aiStatus(config, details)
          if (details && status.ready) Object.assign(status, chatOptions(db, config), { revision: configRevision(db, 'ai') })
          return json(res, 200, status)
        }
        if (path === '/api/ai/models' && req.method === 'POST') {
          const input = await readJson(req, 4096)
          if (input.revision !== undefined) checkAIRevision(db, input.revision)
          const recent = (discoveries.get(user.id) || []).filter(t => Date.now() - t < 60000)
          if (recent.length >= 30) throw new RequestError('加载模型过于频繁，请稍后重试', 429)
          discoveries.set(user.id, [...recent, Date.now()])
          const cancel = new AbortController()
          res.once('close', () => cancel.abort())
          const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(20000)])
          const models = await discoverModels(input, storedAiConfig(), fetcher, signal)
          if (input.revision !== undefined) checkAIRevision(db, input.revision)
          return json(res, 200, models)
        }
        if (path === '/api/ai/options' && req.method === 'PUT') {
          const input = await readJson(req, 4096)
          const config = storedAiConfig()
          if (!aiStatus(config).ready) throw new RequestError('请先配置 AI 服务', 409)
          return json(res, 200, chatOptions(db, config, input))
        }
        if (path === '/api/ai/chat' && req.method === 'POST') {
          const config = storedAiConfig()
          const revision = configRevision(db, 'ai')
          const limit = aiStatus(config, true).capabilities?.maxBytes ?? maxChatBytes
          const input = await readJson(req, Math.min(maxChatBytes, limit))
          checkAIRevision(db, input.revision ?? revision)
          if (!currentUser(db, req)) throw new RequestError('请重新登录', 401)
          if (input.options === undefined && aiStatus(config).ready) input.options = chatOptions(db, config).options
          return await streamChat(req, res, input, config, fetcher)
        }
      }
      if (path.startsWith('/api/')) {
        const body = await readJson(req)
        json(res, 200, handleApi(db, req, res, path, body, secure))
      } else if (vite) {
        vite.middlewares(req, res, () => json(res, 404, { error: '找不到页面' }))
      } else {
        staticResponse(req, res, path, staticDir)
      }
    } catch (err) {
      if (err instanceof RequestError) json(res, err.status, { error: err.message })
      else {
        console.error(err)
        json(res, 500, { error: '服务暂时不可用，请稍后重试' })
      }
    }
  })
  if (dev) {
    const { createServer: createVite } = await import('vite')
    vite = await createVite({
      root,
      server: {
        middlewareMode: true,
        hmr: { server },
        fs: {
          deny: ['.env', '.env.*', '**/*.{sqlite,db,sqlite-*,pem,crt}', '**/data/**', '**/.git/**'],
        },
      },
      appType: 'spa',
    })
  }
  server.once('close', () => {
    db.close()
    vite?.close()
  })
  return server
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const dev = process.argv.includes('--dev')
  const port = Number(process.env.PORT || (dev ? 5173 : 3000))
  const bindHost = process.env.STARSHIP_BIND_HOST || '127.0.0.1'
  if (!dev && !existsSync(join(dist, 'index.html'))) {
    console.error('缺少前端文件，请先运行 npm run build')
    process.exit(1)
  }
  const data = resolve(process.env.STARSHIP_DATA || join(root, 'data'))
  mkdirSync(data, { recursive: true })
  const server = await makeServer({ file: join(data, 'starship.sqlite'), dev })
  server.listen(port, bindHost, () =>
    console.log(`星舟导航已启动  http://127.0.0.1:${server.address().port}/`),
  )
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      server.close()
      server.closeAllConnections()
    })
}
