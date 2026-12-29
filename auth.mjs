import { randomBytes, timingSafeEqual } from 'node:crypto'
import { github } from './github.mjs'
import { account, verify, restore, backup } from './storage.mjs'
import { body } from './management.mjs'

export function sessions({ env, origin, vault, setup, activate, mirror }) {
  const secure = origin.protocol === 'https:'
  const gh = github(
    secure ? { ...env, RENDER_EXTERNAL_HOSTNAME: origin.host } : {},
  )
  const key = secure ? '__Host-mh5' : 'mh5_' + origin.port
  const cookie = (req) =>
    req.headers.cookie
      ?.split(/; */)
      .find((s) => s.startsWith(key + '='))
      ?.slice(key.length + 1)
  const sessions = new Map()
  function valid(req, touch = true) {
    if (!vault.account) return false
    if (gh.valid(req, touch)) return true
    const entry = sessions.get(cookie(req))
    if (
      !entry ||
      entry.until <= Date.now() ||
      entry.last + 900000 <= Date.now()
    )
      return false
    if (touch) entry.last = Date.now()
    return true
  }
  function sign(req, res, logout = false) {
    sessions.delete(cookie(req))
    const token = logout ? '' : randomBytes(32).toString('base64url')
    if (!logout) {
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value)
      sessions.set(token, { last: Date.now(), until: Date.now() + 28800000 })
    }
    res.setHeader(
      'Set-Cookie',
      key +
        '=' +
        token +
        '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
        (logout ? 0 : 28800) +
        (secure ? '; Secure' : ''),
    )
  }
  let busy = false,
    failures = []
  async function handle(req, res) {
    const url = new URL(req.url, origin)
    const path = url.pathname
    const send = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(obj))
    }
    if (req.method === 'GET') {
      if (path === '/auth/status')
        return send(200, {
          ready: !!vault.account,
          github: gh.enabled,
          loggedIn: valid(req, false),
        })
      if (
        vault.account &&
        gh.enabled &&
        ['/auth/github', '/auth/callback'].includes(path)
      )
        return gh.handle(req, res)
      return send(404)
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin.origin ||
      req.headers['x-hub-action'] !== 'confirm'
    )
      return send(403)
    if (path === '/auth/logout') {
      sign(req, res, true)
      if (gh.enabled) return gh.handle(req, res)
      return send(204)
    }
    const setupRequest = path === '/auth/setup'
    const login = path === '/auth/login'
    if (!setupRequest && !login && !valid(req)) return send(401)
    if (setupRequest && vault.account)
      return send(409, { error: '已经完成初始化' })
    failures = failures.filter((t) => t > Date.now() - 60000)
    if (busy || failures.length >= 8)
      return send(429, { error: '请求过于频繁，请稍后重试' })
    busy = true
    try {
      const x = await body(req, setupRequest ? 18 * 1024 * 1024 : 32768)
      if (setupRequest) {
        const code = Buffer.from(String(x.code || '')),
          expected = Buffer.from(setup)
        if (
          code.length !== expected.length ||
          !timingSafeEqual(code, expected)
        ) {
          failures.push(Date.now())
          return send(403, { error: '请使用本次启动时显示的初始化码' })
        }
        const owner = await account(x.name, x.password)
        let state
        if (x.file) state = await restore(x.file, x.phrase)
        else {
          if (
            typeof x.id !== 'string' ||
            !/^[A-Z][A-Z0-9_]{1,23}$/.test(x.id) ||
            typeof x.title !== 'string' ||
            !x.title.trim() ||
            x.title.length > 100
          )
            throw Error('请检查项目编号和名称')
          state = {
            projects: [
              { id: x.id, title: x.title.trim(), summary: '', records: [] },
            ],
            agents: [],
          }
        }
        vault.init(owner, state)
        activate()
      } else if (path === '/auth/export') {
        const bytes = await backup(vault.state, x.phrase)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="memory-hub.mhbak"',
        })
        return res.end(bytes)
      } else if (path === '/auth/backup') {
        if (!(await mirror.sync(true)))
          return send(409, {
            error: '备份未完成，请检查私有仓库、权限与网络，稍后重试',
          })
        return send(200, { ok: true })
      } else if (login || path === '/auth/password') {
        if (
          !(await verify(
            vault.account,
            login ? x.name : vault.account.name,
            x.password,
          ))
        ) {
          failures.push(Date.now())
          return send(401, { error: '账号或密码不正确' })
        }
        if (!login) {
          vault.password(await account(vault.account.name, x.next))
          sessions.clear()
          gh.clear()
        }
      } else return send(404)
      failures = []
      sign(req, res)
      return send(200, { ok: true })
    } catch (e) {
      return send(400, {
        error: /^[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : '请求格式有误或无法保存数据',
      })
    } finally {
      busy = false
    }
  }
  return { handle, valid, enabled: gh.enabled, loginPath: '/?consent=1' }
}
