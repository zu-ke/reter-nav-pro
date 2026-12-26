import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { makeServer } from '../server/index.mjs'

const entries = '203.0.113.10:18080, https://Nav.Example.com, https://other.example.com:8443'
const forwarded = {
  forwarded: 'host=nav.example.com;proto=https',
  'x-forwarded-host': 'nav.example.com',
  'x-forwarded-proto': 'https',
  'x-forwarded-port': '443',
}

async function fixture(t, allowedHosts = entries) {
  const server = await makeServer({ allowedHosts, file: ':memory:' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return async (host, origin, { path = 'setup', method = 'GET', body = {}, headers = {} } = {}) => {
    const payload = method === 'GET' ? '' : JSON.stringify(body)
    const req = request({
      hostname: '127.0.0.1', port: server.address().port, path: `/api/${path}`, method,
      // Preserve separately supplied Host/host or Origin/origin fields for duplicate-header tests.
      headers: Object.entries({
        host, ...(origin === undefined ? {} : { origin }), ...headers,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
      }),
    })
    req.end(payload)
    const [res] = await once(req, 'response')
    let text = ''
    res.setEncoding('utf8')
    for await (const chunk of res) text += chunk
    return { status: res.statusCode, data: JSON.parse(text), cookie: res.headers['set-cookie']?.[0] }
  }
}

test('public entry list accepts each domain and IP with its own scheme and port', async t => {
  const send = await fixture(t)
  for (const [host, origin] of [
    ['nav.example.com', undefined],
    ['NAV.example.com:443', 'https://nav.example.com'],
    ['nav.example.com', 'HTTPS://NAV.EXAMPLE.COM:443'],
    ['other.example.com:8443', 'https://other.example.com:8443'],
    ['203.0.113.10:18080', 'http://203.0.113.10:18080'],
  ]) {
    const { status, data } = await send(host, origin)
    assert.equal(status, 200, `${host} ${data.error || ''}`)
    assert.equal(data.needsSetup, true)
  }
})

test('HTTPS setup, login, password rotation and logout use Secure cookies behind a proxy', async t => {
  const send = await fixture(t, 'https://nav.example.com')
  const host = 'nav.example.com'
  const origin = `https://${host}`
  const password = 'proxy-test-password'
  assert.equal((await send(host)).status, 200)
  async function change(path, method, body, cookie) {
    const headers = { 'x-forwarded-proto': 'http', ...(cookie && { cookie }) }
    const result = await send(host, origin, { path, method, body, headers })
    assert.equal(result.status, 200, `${method} ${path} ${result.data.error || ''}`)
    assert.match(result.cookie, /; Secure(?:;|$)/)
    assert.match(result.cookie, /; HttpOnly; SameSite=Strict; Path=\/; Max-Age=/)
    if (method === 'DELETE') assert.match(result.cookie, /^starship_session=; .*Max-Age=0(?:;|$)/)
    else assert.match(result.cookie, /^starship_session=[a-f0-9]+; .*Max-Age=604800(?:;|$)/)
    return result.cookie.split(';')[0]
  }
  const state = async cookie => (await send(host, origin, { path: 'state', headers: { cookie } })).status
  const first = await change('setup', 'POST', { password })
  assert.equal(await state(first), 200)
  await change('session', 'DELETE', {}, first)
  assert.equal(await state(first), 401)
  const login = await change('session', 'POST', { password })
  const next = await change('password', 'PUT', { current: password, password: 'updated-test-password' }, login)
  assert.equal(await state(login), 401)
  assert.equal(await state(next), 200)
  await change('session', 'DELETE', {}, next)
  assert.equal(await state(next), 401)
})

test('bare HTTP, explicit default ports, local health and clients without Origin stay compatible', async t => {
  const send = await fixture(t, 'example.com, http://EXAMPLE.com:80, https://other.example.com:443, [2001:db8::1]:8080')
  for (const [host, origin] of [
    ['example.com:80', 'http://example.com'],
    ['EXAMPLE.com', 'http://example.com:80'],
    ['other.example.com', 'https://other.example.com'],
    ['[2001:DB8::1]:8080', 'http://[2001:db8::1]:8080'],
    ['localhost:3000', 'http://localhost:3000'],
    ['127.0.0.1', 'http://127.0.0.1:80'],
  ]) assert.equal((await send(host, origin, { path: 'health' })).status, 200)
  const setup = await send('example.com', undefined, {
    method: 'POST', body: { password: 'proxy-test-password' }, headers: forwarded,
  })
  assert.equal(setup.status, 200)
  assert.match(setup.cookie, /; HttpOnly; SameSite=Strict/)
  assert.doesNotMatch(setup.cookie, /; Secure/)
  assert.equal((await send('example.com', undefined, { path: 'state' })).status, 401)
  const login = await send('other.example.com', undefined, {
    path: 'session', method: 'POST', body: { password: 'proxy-test-password' },
  })
  assert.equal(login.status, 200)
  assert.match(login.cookie, /; Secure(?:;|$)/)
})

test('empty configuration keeps public access closed and permits local health checks', async t => {
  const send = await fixture(t, '')
  for (const host of ['localhost', '127.0.0.1:3000']) {
    assert.equal((await send(host, undefined, { path: 'health' })).data.ok, true)
    assert.equal((await send(host, `http://${host}`)).status, 200)
    assert.equal((await send(host, `https://${host}`, { headers: forwarded })).status, 403)
  }
  assert.equal((await send('nav.example.com', undefined, { headers: forwarded })).status, 403)
})

test('direct IP login survives a logout request from a different listed origin', async t => {
  const send = await fixture(t)
  const host = '203.0.113.10:18080'
  const origin = `http://${host}`
  const post = { method: 'POST', body: { password: 'proxy-test-password' } }
  assert.equal((await send(host, origin, post)).status, 200)
  const login = await send(host, origin, { ...post, path: 'session' })
  assert.equal(login.status, 200)
  assert.doesNotMatch(login.cookie, /; Secure/)
  const headers = { cookie: login.cookie.split(';')[0] }
  const logout = { path: 'session', method: 'DELETE', headers }
  assert.equal((await send(host, 'https://nav.example.com', logout)).status, 403)
  assert.equal((await send(host, origin, { path: 'state', headers })).status, 200)
  const result = await send(host, origin, logout)
  assert.equal(result.status, 200)
  assert.match(result.cookie, /; Max-Age=0$/)
  assert.equal((await send(host, origin, { path: 'state', headers })).status, 401)
})

test('unknown or malformed Host and missing or wrong public ports fail even with proxy headers', async t => {
  const send = await fixture(t)
  for (const host of [
    'unknown.example.com', 'nav.example.com.evil', 'nav.example.com:80', 'nav.example.com:8443',
    '203.0.113.10', 'other.example.com', 'other.example.com:443', 'localhost:65536', '127.1',
    'https://nav.example.com', 'user@nav.example.com', 'nav.example.com/', 'nav.example.com,localhost',
  ]) {
    const result = await send(host, undefined, { path: 'health', headers: forwarded })
    assert.equal(result.status, 403, host)
    assert.match(result.data.error, /Host/)
  }
  assert.equal((await send('nav.example.com', undefined, { headers: { Host: 'localhost' } })).status, 403)
})

test('an Origin must match this Host even if another listed entry or forwarding header would match', async t => {
  const send = await fixture(t)
  for (const origin of [
    'http://nav.example.com', 'https://other.example.com:8443', 'http://203.0.113.10:18080',
    'https://nav.example.com:8443', 'https://unknown.example.com', 'https://nav.example.com/',
    'https://user@nav.example.com', 'https://nav.example.com?x', 'null', '',
  ]) {
    const result = await send('nav.example.com', origin, { method: 'POST', headers: forwarded })
    assert.equal(result.status, 403, origin)
    assert.match(result.data.error, /Origin/)
  }
  assert.equal((await send('203.0.113.10:18080', 'https://203.0.113.10:18080', { headers: forwarded })).status, 403)
  assert.equal((await send('localhost', 'https://nav.example.com', { path: 'health' })).status, 403)
  for (const Origin of ['https://nav.example.com', 'https://other.example.com:8443'])
    assert.equal((await send('nav.example.com', 'https://nav.example.com', { headers: { Origin } })).status, 403)
  assert.equal((await send('nav.example.com')).data.needsSetup, true)
})

test('invalid or ambiguous public entries fail at startup in either order', async () => {
  for (const allowedHosts of [
    '*', '*.example.com', 'https://user@nav.example.com', 'https://nav.example.com/path',
    'https://nav.example.com?x', 'ftp://nav.example.com', 'nav.example.com:65536', '127.1', 'nav..example.com',
    'nav.example.com,https://NAV.example.com:443', 'https://nav.example.com,nav.example.com:80',
    'http://nav.example.com:443,https://nav.example.com',
    'https://nav.example.com:8443,http://nav.example.com:8443',
  ]) await assert.rejects(makeServer({ allowedHosts }), /STARSHIP_ALLOWED_HOST/)
})
