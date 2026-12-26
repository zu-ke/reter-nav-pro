import { isIP } from 'node:net'
import { RequestError } from './api.mjs'

const publicEntry = /^(?:(https?):\/\/)?([a-z0-9.-]+|\[[a-f0-9:.]+\])(?::([1-9]\d{0,4}))?$/
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function validHostname(name) {
  if (name.startsWith('[')) return isIP(name.slice(1, -1)) === 6
  if (/^[\d.]+$/.test(name)) return isIP(name) === 4
  return name.length <= 253 && name.split('.').every(label => dnsLabel.test(label))
}

function entry(scheme, name, port) {
  const secure = scheme === 'https'
  const defaultPort = secure ? '443' : '80'
  const hosts = port && port !== defaultPort ? [`${name}:${port}`] : [name, `${name}:${defaultPort}`]
  return { secure, hosts, origins: hosts.map(host => `${scheme}://${host}`) }
}

export function createOriginPolicy(allowedHosts) {
  const entries = new Map()
  const list = allowedHosts.trim() ? allowedHosts.split(',') : []
  for (const [index, raw] of list.entries()) {
    const [, scheme = 'http', name, port] = publicEntry.exec(raw.trim().toLowerCase()) || []
    if (!name || !validHostname(name) || Number(port) > 65535)
      throw new Error(`STARSHIP_ALLOWED_HOST 第 ${index + 1} 项无效，请填写域名或 IP，可带 http://、https:// 和端口`)
    const current = entry(scheme, name, port)
    for (const host of current.hosts) {
      if (entries.has(host) && entries.get(host).secure !== current.secure)
        throw new Error(`STARSHIP_ALLOWED_HOST 第 ${index + 1} 项与已有入口的 HTTP/HTTPS 协议冲突`)
      entries.set(host, current)
    }
  }

  // Only the configured public entry determines TLS, including when a proxy connects over HTTP.
  return req => {
    const { host, origin } = req.headersDistinct
    const authority = host?.length === 1 ? host[0].toLowerCase() : ''
    let current = entries.get(authority)
    if (!current) {
      const local = /^(localhost|127\.0\.0\.1)(?::([1-9]\d{0,4}))?$/.exec(authority)
      if (!local || Number(local[2]) > 65535)
        throw new RequestError('未允许此 Host，请检查 STARSHIP_ALLOWED_HOST 和反向代理转发的主机名及端口', 403)
      current = entry('http', local[1], local[2])
    }
    if (origin && (origin.length !== 1 || !current.origins.includes(origin[0].toLowerCase())))
      throw new RequestError('请求来源 Origin 与当前入口不符，请检查协议、主机名和端口', 403)
    return current.secure
  }
}
