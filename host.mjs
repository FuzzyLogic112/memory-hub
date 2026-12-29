import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { openStore } from './storage.mjs'
import { mirror } from './backup.mjs'
import { sessions } from './auth.mjs'
import { panel } from './panel.mjs'
import { management } from './management.mjs'
import { listener } from './server.mjs'
import { createOAuth } from './oauth.mjs'
import { webhook } from './live.mjs'

export function application(env = process.env) {
  const port = Number(env.PORT || env.HUB_PORT || 8789)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('无效的端口')
  const bind = env.HUB_BIND || '127.0.0.1'
  const publicURL =
    env.HUB_PUBLIC_URL ||
    (env.RENDER_EXTERNAL_HOSTNAME
      ? 'https://' + env.RENDER_EXTERNAL_HOSTNAME
      : 'http://127.0.0.1:' + port)
  const url = new URL(publicURL)
  const https = url.protocol === 'https:'
  if (
    url.origin !== publicURL.replace(/\/$/, '') ||
    (!https &&
      !(
        url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(url.hostname)
      ))
  )
    throw Error('HUB_PUBLIC_URL 仅接受 HTTPS 根地址或本机回环地址')
  const setup = env.HUB_SETUP_CODE || randomBytes(18).toString('base64url')
  if (!['127.0.0.1', '0.0.0.0'].includes(bind))
    throw Error('HUB_BIND 仅支持 127.0.0.1 或 0.0.0.0')
  const vault = openStore(
    resolve(
      env.HUB_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url)),
    ),
  )
  if (!vault.account && ((https && !env.HUB_SETUP_CODE) || setup.length < 16))
    throw Error('请在服务设置中提供至少 16 位随机 HUB_SETUP_CODE')
  const backup = mirror(env, vault)
  const activity = new Map()
  let manager, ui, oauth, dispatch
  const auth = sessions({
    env,
    origin: url,
    vault,
    setup,
    activate,
    mirror: backup,
  })
  let budget = 240,
    reset = Date.now() + 60000
  function admit() {
    if (Date.now() > reset) {
      budget = 240
      reset = Date.now() + 60000
    }
    return --budget >= 0
  }
  function activate() {
    if (vault.account) {
      manager = management(vault, {
        oauth: https,
        activity: (id, repo) => activity.get(id + ':' + repo) || [],
        system: () => ({
          oauth: https,
          github: auth.enabled,
          backup: backup.info(),
          webhook: !!env.HUB_HOOK_SECRET,
          home: manager.home,
        }),
      })
    }
    ui = panel(manager, {}, undefined, auth, null, manager)
    if (manager && https) {
      oauth = createOAuth({
        origin: url.origin,
        auth,
        manager,
        redis: vault.tickets,
        key: vault.key,
        audit: ui.record,
      })
      ui.connectOAuth(oauth)
    }
    if (manager)
      [dispatch] = listener(
        manager,
        undefined,
        ui.record,
        null,
        oauth,
        admit,
      ).listeners('request')
  }
  activate()
  const server = createServer((req, res) => {
    const stop = (status) => {
      res.writeHead(status)
      res.end()
    }
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET' && req.url === '/healthz') return stop(200)
    if (req.headers.host?.toLowerCase() !== url.host) return stop(403)
    if (oauth?.matches(req.url)) return oauth.handle(req, res)
    if (req.headers.origin && req.headers.origin !== url.origin)
      return stop(403)
    if (req.url === '/mcp' || req.url.startsWith('/api/v1/tools/')) {
      if (!dispatch) return stop(503)
      if (req.method === 'POST') {
        const n = Number(req.headers['content-length'])
        if (!Number.isSafeInteger(n) || n < 0 || n > 65536) return stop(413)
      }
      req.headers.host = '127.0.0.1:' + port
      return dispatch(req, res)
    }
    if (req.url.startsWith('/hooks/github/')) {
      const id = req.url.slice('/hooks/github/'.length)
      const project = manager?.projects.find((p) => p.id === id)
      if (!project?.repo || !https || !env.HUB_HOOK_SECRET) return stop(404)
      const key = id + ':' + project.repo
      const storage = {
        append: async (_, item) => {
          const events = activity.get(key) || []
          if (!events.some((e) => e.id === item.id))
            activity.set(key, [item, ...events].slice(0, 200))
        },
      }
      return webhook(
        req,
        res,
        storage,
        env.HUB_HOOK_SECRET,
        new URL(project.repo).pathname.slice(1),
      )
    }
    if (
      req.method === 'POST' &&
      req.url.startsWith('/admin/') &&
      req.headers.origin !== url.origin
    )
      return stop(403)
    return ui.handle(req, res)
  })
  const timer = setInterval(() => void backup.sync(), 60000)
  timer.unref()
  server.once('close', () => {
    clearInterval(timer)
    vault.close()
  })
  return {
    server,
    port,
    bind,
    origin: url.origin,
    setup: vault.account ? null : setup,
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const app = application()
  app.server.on('error', (e) => {
    console.error(
      e.code === 'EADDRINUSE'
        ? '端口正在使用，请检查是否已经启动 Memory Hub，或设置 HUB_PORT。'
        : '无法启动 ' + e.code,
    )
    process.exitCode = 1
  })
  app.server.listen(app.port, app.bind, () => {
    const local = app.origin.startsWith('http:')
    console.log('Memory Hub 5.0   ' + app.origin)
    if (app.setup && local && !process.env.HUB_SETUP_CODE)
      console.log('首次初始化码  ' + app.setup)
    if (
      local &&
      !process.env.HUB_NO_OPEN &&
      process.argv.includes('--open') &&
      process.platform === 'win32'
    ) {
      const target =
        app.origin +
        '/' +
        (app.setup ? '#setup=' + encodeURIComponent(app.setup) : '')
      execFile(
        'rundll32.exe',
        ['url.dll,FileProtocolHandler', target],
        { windowsHide: true },
        (e) => {
          if (e) console.log('请手动打开浏览器访问上方地址')
        },
      )
    }
  })
}
