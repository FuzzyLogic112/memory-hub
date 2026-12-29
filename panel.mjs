import { connectivity } from './connectivity.mjs'
import { body } from './management.mjs'
import { github } from './github.mjs'
import { readFileSync } from 'node:fs'
import { createHash, timingSafeEqual } from 'node:crypto'

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
const assets = new Map([
  ['/', 'text/html'],
  ['/style.css', 'text/css'],
  ['/manage.js', 'text/javascript'],
  ['/check.js', 'text/javascript'],
  ['/setup.js', 'text/javascript'],
  ['/setup.css', 'text/css'],
  ['/live.js', 'text/javascript'],
  ['/app.js', 'text/javascript'],
])
const icons = JSON.parse(read('panel/icons.json'))
const license = read('node_modules/lucide-static/LICENSE')
const sprite =
  '<!--' +
  license +
  '-->' +
  '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true">' +
  icons
    .map((name) => {
      const svg = read('node_modules/lucide-static/icons/' + name + '.svg')
      return (
        '<symbol id="i-' +
        name +
        '" viewBox="0 0 24 24">' +
        svg.slice(
          svg.indexOf('>', svg.indexOf('<svg')) + 1,
          svg.lastIndexOf('</svg>'),
        ) +
        '</symbol>'
      )
    })
    .join('') +
  '</svg>'
const files = new Map(
  [...assets.keys()].map((path) => [
    path,
    read('panel' + (path === '/' ? '/index.html' : path)).replace(
      '<!--sprite-->',
      sprite,
    ),
  ]),
)
export function panel(
  db,
  data,
  digest,
  auth = github(process.env),
  live,
  manager,
) {
  let oauth
  const events = []
  const checks = connectivity()
  function record(agent, action, result, project = manager?.home, info) {
    checks.record(agent, action, result, project, info)
    events.unshift({ time: Date.now(), agent, action, result, project })
    if (events.length > 200) events.pop()
  }
  return {
    connectOAuth(value) {
      oauth = value
    },
    record,
    handle(req, res) {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      )
      const path = req.url.startsWith('/?') ? '/' : req.url
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(obj))
      }
      if (assets.has(path) && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': assets.get(path) + '; charset=utf-8',
        })
        return res.end(files.get(path))
      }
      if (path.startsWith('/auth/'))
        return auth.handle(req, res).catch(() => send(503))
      if (!path.startsWith('/admin/')) return send(404)
      const token = /^Bearer (adm_[a-f0-9]{64})$/.exec(
        req.headers.authorization || '',
      )
      if (
        !(
          req.headers.authorization === undefined &&
          auth.valid(
            req,
            path !== '/admin/live' && !path.startsWith('/admin/check/'),
          )
        ) &&
        (!token ||
          !/^[a-f0-9]{64}$/.test(digest) ||
          !timingSafeEqual(
            createHash('sha256').update(token[1]).digest(),
            Buffer.from(digest, 'hex'),
          ))
      )
        return send(401)
      if (manager) {
        const id = req.headers['x-hub-project'] || manager.home
        const check =
          /^\/admin\/check\/([a-z0-9_-]{1,80})(?:\/([a-f0-9]{64}))?(?:\?since=([a-f0-9-]{36}\.\d{1,16}\.\d{1,16}))?$/.exec(
            path,
          )
        if (check && req.method === 'GET') {
          const run = async () => {
            let selected
            try {
              selected = manager.checkMember(id, check[1])
            } catch {
              return send(404)
            }
            const revision = manager.version
            const directory = oauth
              ? await oauth.snapshot(id, req).catch(() => null)
              : null
            if (revision !== manager.version) return send(409)
            return send(
              200,
              checks.inspect(
                id,
                selected.agent,
                selected.epoch,
                directory,
                check[3],
                check[2],
              ),
            )
          }
          return run().catch(() => send(503))
        }
        if (
          req.method === 'GET' &&
          ['/admin/live', '/admin/data'].includes(path)
        ) {
          return manager
            .snapshot(id)
            .then(async (d) =>
              send(200, {
                ...d,
                connections: oauth
                  ? await oauth.snapshot(id, req).catch(() => null)
                  : null,
                events: events.filter((e) => e.project === id),
              }),
            )
            .catch(() => send(503))
        }
        if (
          req.method === 'POST' &&
          path === '/admin/manage' &&
          req.headers['x-hub-action'] === 'confirm'
        ) {
          return body(req)
            .then((x) => {
              if (
                oauth &&
                typeof x?.action === 'string' &&
                x.action.startsWith('oauth')
              ) {
                manager.scope(id)
                return oauth.change(id, x)
              }
              return manager.mutate(id, x)
            })
            .then((result) => send(200, result))
            .catch((err) =>
              send(409, {
                error:
                  err.message?.length < 55 && !err.message.match(/[a-z]{3}/i)
                    ? err.message
                    : '操作失败，请刷新并检查输入',
              }),
            )
        }
        return send(404)
      }
      return send(503)
    },
  }
}
