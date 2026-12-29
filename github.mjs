import { createHash, randomBytes } from 'node:crypto'

const nonce = () => randomBytes(32).toString('base64url')
const session = '__Host-hub_session',
  flow = '__Host-hub_flow'
function cookie(req, key) {
  return req.headers.cookie
    ?.split(/; */)
    .find((s) => s.startsWith(key + '='))
    ?.slice(key.length + 1)
}
const set = (key, value, seconds) =>
  key +
  '=' +
  value +
  '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
  seconds
export function github(env, request = fetch, now = Date.now) {
  const {
    GITHUB_CLIENT_ID: client_id,
    GITHUB_CLIENT_SECRET: client_secret,
    HUB_OWNER_ID: owner,
    RENDER_EXTERNAL_HOSTNAME: host,
  } = env
  const enabled = Boolean(
    client_id && client_secret && host && /^[1-9]\d+$/.test(owner),
  )
  const redirect_uri = 'https://' + host + '/auth/callback'
  const pending = new Map(),
    sessions = new Map()
  function add(map, id, value, ttl, limit) {
    for (const [k, v] of map) if (v.until <= now()) map.delete(k)
    if (map.size >= limit) map.delete(map.keys().next().value)
    map.set(id, { ...value, until: now() + ttl * 1000 })
  }
  function valid(req, touch = true) {
    const s = sessions.get(cookie(req, session))
    if (!enabled || !s || s.until <= now() || s.last + 900000 <= now())
      return false
    if (touch) s.last = now()
    return true
  }
  async function handle(req, res) {
    const url = new URL('https://localhost' + req.url)
    const end = (status) => {
      res.writeHead(status)
      res.end()
    }
    const redirect = (location, cookies = []) => {
      res.writeHead(303, { Location: location, 'Set-Cookie': cookies })
      res.end()
    }
    if (
      url.pathname === '/auth/logout' &&
      req.method === 'POST' &&
      req.headers['x-hub-action'] === 'confirm'
    ) {
      sessions.delete(cookie(req, session))
      res.setHeader('Set-Cookie', set(session, '', 0))
      return end(204)
    }
    if (req.method !== 'GET') return end(405)
    if (!enabled) return redirect('/?login=unavailable')
    if (url.pathname === '/auth/github') {
      const state = nonce(),
        verifier = nonce(),
        browser = nonce()
      const consent = url.searchParams.get('consent') === '1'
      add(pending, browser, { state, verifier, consent }, 600, 2048)
      const params = new URLSearchParams({
        client_id,
        redirect_uri,
        state,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
      })
      return redirect('https://github.com/login/oauth/authorize?' + params, [
        set(flow, browser, 600),
      ])
    }
    if (url.pathname !== '/auth/callback') return end(404)
    const browser = cookie(req, flow),
      entry = pending.get(browser)
    const code = url.searchParams.get('code')
    const clear = set(flow, '', 0)
    if (
      !entry ||
      entry.until <= now() ||
      entry.state !== url.searchParams.get('state')
    )
      return redirect('/?login=expired')
    pending.delete(browser)
    if (!code) return redirect('/?login=cancelled', [clear])
    async function json(target, init) {
      const r = await request(target, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      })
      if (!r.ok) throw Error('GitHub unavailable')
      return r.json()
    }
    try {
      const result = await json('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({
          client_id,
          client_secret,
          redirect_uri,
          code,
          code_verifier: entry.verifier,
        }),
      })
      if (!result.access_token) throw Error('No token')
      const user = await json('https://api.github.com/user', {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Memory-Hub-Login',
          Authorization: 'Bearer ' + result.access_token,
        },
      })
      if (!Number.isSafeInteger(user.id) || String(user.id) !== owner)
        return redirect('/?login=denied', [clear])
      sessions.delete(cookie(req, session))
      const id = nonce()
      add(sessions, id, { last: now() }, 28800, 64)
      return redirect(entry.consent ? '/oauth/consent' : '/?login=ok', [
        clear,
        set(session, id, 28800),
      ])
    } catch {
      return redirect('/?login=failed', [clear])
    }
  }
  return { handle, valid, enabled, clear: () => sessions.clear() }
}
