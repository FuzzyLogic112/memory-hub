import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { callback } from './clients.mjs'

const hash = (x) => createHash('sha256').update(x).digest('hex')
export const connectionId = (family) => hash(family)
const retention = 31 * 86400
// The dashboard only receives opaque row handles. Never return browser IDs,
// raw pending requests, authorization codes, family identifiers or tokens.
export function connections(store, manager, audit) {
  const diagnostics = [],
    recent = new Map()
  function log(action, result) {
    diagnostics.unshift({ time: Date.now(), action, result })
    if (diagnostics.length > 60) diagnostics.pop()
  }
  let queue = Promise.resolve()
  async function list(project) {
    return ((await store.get('links', project)) || []).filter(
      (x) => x.until > Date.now(),
    )
  }
  function update(project, fn) {
    const job = queue.then(async () => {
      const links = await list(project)
      const result = await fn(links)
      await store.put('links', project, links.slice(0, 200), retention)
      return result
    })
    queue = job.catch(() => {})
    return job
  }
  const waiting = new Map()
  function pending(browser, flow) {
    const id = hash(browser)
    if (waiting.size >= 100 && !waiting.has(id))
      waiting.delete(waiting.keys().next().value)
    waiting.set(id, {
      id,
      browser,
      origin: callback(flow.redirectUri).origin,
      expires: flow.expires || Date.now() + 600000,
    })
  }
  function clear(browser) {
    waiting.delete(hash(browser))
  }
  async function remember(session, used = false) {
    const { family, binding, until } = session
    const id = connectionId(family)
    const time = Date.now()
    if (used && time - (recent.get(id) || 0) < 30000) return
    await update(binding.project, async (links) => {
      const idx = links.findIndex((l) => l.id === id)
      const prev = idx === -1 ? null : links.splice(idx, 1)[0]
      links.unshift({
        id,
        binding,
        family,
        until,
        origin: session.origin || '历史连接',
        type: session.type || 'OAuth',
        since: prev?.since || session.since || time,
        last: used ? time : prev?.last,
      })
    })
    if (recent.size > 400) recent.clear()
    if (used) recent.set(id, time)
  }
  async function snapshot(project, browser) {
    const items = await list(project)
    const links = (
      await Promise.all(
        items.map(async (x) => {
          const { family, binding, ...info } = x
          const grant = manager.oauthGrant(binding)
          const enabled = await store.get('family', family)
          if (!grant || binding.project !== project || !enabled) return null
          return {
            ...info,
            agent: binding.agent,
            mode: binding.mode,
            until: Math.min(grant.expires, x.until),
            paused: enabled === 'paused',
          }
        }),
      )
    ).filter(Boolean)
    const requests = []
    for (const [id, p] of waiting) {
      if (p.expires <= Date.now()) {
        waiting.delete(id)
        continue
      }
      requests.push({
        id,
        origin: p.origin,
        expires: p.expires,
        here: p.browser === browser,
      })
    }
    return { links, requests, diagnostics }
  }
  async function change(project, x) {
    if (x.action === 'oauthRegister') {
      let uri
      try {
        uri = callback(x.uri).href
      } catch {
        throw Error('请核对完整回调地址，不能包含参数或片段')
      }
      const id = randomUUID(),
        secret = 'hoc_' + randomBytes(32).toString('hex')
      await store.put(
        'client',
        id,
        {
          client_id: id,
          client_secret: secret,
          client_secret_expires_at: 0,
          redirect_uris: [uri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'client_secret_post',
          manual: true,
        },
        365 * 86400,
      )
      log('手动登记客户端', '已登记，尚未获得项目权限')
      return { client_id: id, client_secret: secret }
    }
    if (x.action === 'oauthReject') {
      const p = waiting.get(x.id)
      if (!p || !(await store.get('pending', p.browser, true)))
        throw Error('申请已处理或过期')
      waiting.delete(x.id)
      log('接入申请', '已拒绝')
      return { ok: true }
    }
    if (!['oauthPause', 'oauthResume', 'oauthDisconnect'].includes(x.action))
      throw Error('无效操作')
    const link = (await list(project)).find(
      (l) => l.id === x.id && l.binding.project === project,
    )
    if (
      !link ||
      !manager.oauthGrant(link.binding) ||
      !(await store.get('family', link.family))
    )
      throw Error('连接已失效')
    if (x.action === 'oauthDisconnect')
      await store.remove('family', link.family)
    else {
      const ttl = Math.ceil((link.until - Date.now()) / 1000)
      if (ttl <= 0) throw Error('连接已过期')
      await store.put(
        'family',
        link.family,
        x.action === 'oauthPause' ? 'paused' : true,
        ttl,
        true,
      )
    }
    audit?.(
      link.binding.agent,
      {
        oauthPause: '暂停连接',
        oauthResume: '恢复连接',
        oauthDisconnect: '撤销连接',
      }[x.action],
      '成功',
      project,
    )
    return { ok: true }
  }
  return { log, snapshot, change, pending, clear, remember }
}
