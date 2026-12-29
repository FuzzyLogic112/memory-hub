import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'

const fail = () => {
  throw Error('Invalid client metadata')
}
function parse(raw) {
  if (
    typeof raw !== 'string' ||
    raw.length > 1024 ||
    !raw ||
    /[\s\\?#*]|%(?:00|0a|0d|5c|2f|2e)/i.test(raw)
  )
    fail()
  const u = new URL(raw)
  if (u.href !== raw || u.username || u.password || u.pathname.startsWith('//'))
    fail()
  return u
}
function publicHost(u) {
  const host = u.hostname
  if (
    u.protocol !== 'https:' ||
    !host.includes('.') ||
    isIP(host) ||
    host.length > 253 ||
    host
      .split('.')
      .some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
    /(?:^|\.)(?:local|localhost|internal|lan|home|invalid|onion|arpa)$/.test(
      host,
    )
  )
    fail()
}
export function callback(raw) {
  const u = parse(raw)
  const loop = ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)
  if (loop) {
    if (u.protocol !== 'http:' || !u.port || Number(u.port) < 1024) fail()
  } else {
    publicHost(u)
    if (u.pathname === '/' || /(^|\.)chatgpt\.com\./.test(u.hostname)) fail()
  }
  return u
}
export function publicIP(ip) {
  const a = ipaddr.parse(ip)
  return (
    a.range() === 'unicast' &&
    (a.kind() === 'ipv4' ||
      (a.match(ipaddr.parse('2000::'), 3) &&
        !a.match(ipaddr.parse('2001::'), 23)))
  )
}
// Pin the selected public address to this TLS connection. No redirects,
// proxy agent, ambient credentials, custom ports or private destinations.
export async function readDocument(url) {
  const signal = AbortSignal.timeout(4000)
  const addresses = await lookup(url.hostname, { all: true, verbatim: true })
  if (!addresses.length || !addresses.every((x) => publicIP(x.address))) fail()
  signal.throwIfAborted()
  const { address, family } = addresses[0]
  return new Promise((resolve, reject) => {
    const r = request(
      url,
      {
        signal,
        agent: false,
        autoSelectFamily: false,
        headers: {
          Accept: 'application/json, application/client-id-metadata+json',
        },
        lookup: (_host, _options, cb) => cb(null, address, family),
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !/^application\/(?:client-id-metadata\+)?json(?:;|$)/i.test(
            res.headers['content-type'] || '',
          )
        ) {
          res.destroy()
          return reject(Error('Metadata response invalid'))
        }
        const chunks = []
        let n = 0
        res.on('error', reject)
        res.on('data', (chunk) => {
          if ((n += chunk.length) > 16384)
            res.destroy(Error('Metadata too large'))
          else chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (e) {
            reject(e)
          }
        })
      },
    )
    r.on('error', reject)
    r.end()
  })
}
export async function clientDocument(id, fetcher = readDocument) {
  const u = parse(id)
  publicHost(u)
  if (u.port || u.pathname === '/') fail()
  const doc = await fetcher(u)
  if (
    doc.client_id !== id ||
    typeof doc.client_name !== 'string' ||
    !doc.client_name.trim() ||
    doc.client_secret !== undefined ||
    (doc.token_endpoint_auth_method ?? 'none') !== 'none' ||
    !Array.isArray(doc.redirect_uris) ||
    !doc.redirect_uris.length ||
    doc.redirect_uris.length > 8
  )
    fail()
  for (const uri of doc.redirect_uris) callback(uri)
  return {
    client_id: id,
    client_name: doc.client_name.slice(0, 80),
    redirect_uris: doc.redirect_uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }
}
