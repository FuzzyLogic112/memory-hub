import { DatabaseSync } from 'node:sqlite'
import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
const derive = (password, salt) =>
  promisify(scrypt)(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  })
const max = 12 * 1024 * 1024
export function requirePassword(p) {
  if (typeof p !== 'string' || p.trim().length < 12 || p.length > 256)
    throw Error('密码需为 12 到 256 个字符')
}
export async function account(name, password) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_.-]{2,40}$/u.test(name))
    throw Error('账号需为 2 到 40 个汉字、字母、数字或 . _ -')
  requirePassword(password)
  const salt = randomBytes(16).toString('hex')
  return { name, salt, hash: (await derive(password, salt)).toString('hex') }
}
export async function verify(user, name, pass) {
  if (!user || typeof pass !== 'string' || pass.length > 256) return false
  return (
    timingSafeEqual(
      Buffer.from(user.hash, 'hex'),
      await derive(pass, user.salt),
    ) && user.name === name
  )
}
function pack(obj, key, label) {
  const body = Buffer.from(JSON.stringify(obj))
  if (body.length > max) throw Error('数据超出容量')
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(label))
  const encrypted = Buffer.concat([c.update(body), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), encrypted])
}
function unpack(bytes, key, label) {
  const b = Buffer.from(bytes)
  const c = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  c.setAAD(Buffer.from(label))
  c.setAuthTag(b.subarray(12, 28))
  return JSON.parse(
    Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(),
  )
}
const header = Buffer.from('MHUB5\n')
function portable(state) {
  const ids = new Set()
  const projects = state.projects.map(
    ({ id, title, summary, repo, records }) => {
      if (
        typeof id !== 'string' ||
        !/^[A-Z][A-Z0-9_]{1,23}$/.test(id) ||
        ids.has(id) ||
        !title ||
        typeof title !== 'string' ||
        typeof summary !== 'string' ||
        (repo && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(repo)) ||
        !Array.isArray(records)
      )
        throw Error()
      ids.add(id)
      for (const r of records) {
        if (
          !r ||
          r.project_id !== id ||
          typeof r.task_id !== 'string' ||
          !r.task_id.startsWith(id + '-') ||
          !/^[-A-Za-z0-9_]+$/.test(r.task_id) ||
          !/^[-a-fA-F0-9]+$/.test(r.id) ||
          ![
            'task',
            'memory',
            'decision',
            'progress',
            'report',
            'handoff',
            'accepted',
            'assign',
            'archive',
            'restore',
            'cancel',
          ].includes(r.kind)
        )
          throw Error()
        if (
          r.kind === 'progress' &&
          (!Number.isInteger(r.percent) || r.percent < 0 || r.percent > 100)
        )
          throw Error()
        if (
          r.kind === 'decision' &&
          !['approve', 'return', 'reopen'].includes(r.action)
        )
          throw Error()
        if (
          r.kind === 'report' &&
          !['pass', 'fail', 'review'].includes(r.verdict)
        )
          throw Error()
      }
      return { id, title, summary, repo, records }
    },
  )
  if (!projects.length) throw Error()
  const seen = new Set()
  const agents = state.agents.map(
    ({ agent_id, provider, role, access, deleted }) => {
      if (
        typeof agent_id !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,47}$/.test(agent_id) ||
        agent_id === 'admin' ||
        seen.has(agent_id)
      )
        throw Error()
      seen.add(agent_id)
      if (deleted) return { agent_id, deleted: true }
      if (
        typeof provider !== 'string' ||
        typeof access !== 'object' ||
        !/^[A-Z0-9_-]{1,48}$/.test(provider) ||
        typeof role !== 'string' ||
        !access ||
        Array.isArray(access)
      )
        throw Error()
      for (const [p, mode] of Object.entries(access))
        if (!ids.has(p) || !['read', 'review', 'work'].includes(mode))
          throw Error()
      return { agent_id, provider, role, access, expires: 0, paused: true }
    },
  )
  return { projects, agents }
}
export async function backup(state, password) {
  requirePassword(password)
  const salt = randomBytes(16)
  return Buffer.concat([
    header,
    salt,
    pack(portable(state), await derive(password, salt), 'Memory Hub backup v5'),
  ])
}
export async function restore(data, password) {
  try {
    requirePassword(password)
    const b = Buffer.from(data, 'base64')
    if (b.length > max + 100 || !b.subarray(0, 6).equals(header)) throw Error()
    return portable(
      unpack(
        b.subarray(22),
        await derive(password, b.subarray(6, 22)),
        'Memory Hub backup v5',
      ),
    )
  } catch {
    throw Error('备份格式或密码有误，未导入数据')
  }
}
export function openStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'hub.sqlite'),
    keyfile = join(dir, 'hub.key')
  if (!existsSync(keyfile)) {
    if (existsSync(file)) throw Error('数据密钥缺失，请恢复对应的 hub.key')
    writeFileSync(keyfile, randomBytes(32), { flag: 'wx', mode: 0o600 })
  }
  const key = readFileSync(keyfile)
  if (key.length !== 32) throw Error('数据密钥无效')
  const db = new DatabaseSync(file)
  db.exec(
    'PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS hub(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,value BLOB NOT NULL); CREATE TABLE IF NOT EXISTS tickets(k TEXT PRIMARY KEY,v TEXT NOT NULL,until INTEGER NOT NULL);',
  )
  const row = db.prepare('SELECT version,value FROM hub WHERE id=1').get()
  let version = row?.version || 0
  let payload = row ? unpack(row.value, key, 'local-v5') : null
  function commit(next) {
    const bytes = pack(next, key, 'local-v5')
    const result = version
      ? db
          .prepare(
            'UPDATE hub SET value=?,version=version+1 WHERE id=1 AND version=?',
          )
          .run(bytes, version)
      : db.prepare('INSERT INTO hub VALUES(1,1,?)').run(bytes)
    if (!result.changes) throw Error('数据已更新，请重启后再试')
    version++
    payload = next
  }
  const tickets = {
    get: (k) =>
      db
        .prepare('SELECT v FROM tickets WHERE k=? AND until>?')
        .get(k, Date.now())?.v,
    call: (command, k) => {
      if (command !== 'GETDEL') throw Error()
      return db
        .prepare('DELETE FROM tickets WHERE k=? AND until>? RETURNING v')
        .get(k, Date.now())?.v
    },
    del: (k) => db.prepare('DELETE FROM tickets WHERE k=?').run(k).changes,
    set(k, v, ex, ttl, xx) {
      if (ex !== 'EX' || !(ttl > 0)) throw Error()
      const now = Date.now()
      db.prepare('DELETE FROM tickets WHERE until<=?').run(now)
      if (xx === 'XX')
        return db
          .prepare('UPDATE tickets SET v=?,until=? WHERE k=?')
          .run(v, now + ttl * 1000, k).changes
          ? 'OK'
          : null
      db.prepare('INSERT OR REPLACE INTO tickets VALUES(?,?,?)').run(
        k,
        v,
        now + ttl * 1000,
      )
      return 'OK'
    },
  }
  return {
    key,
    tickets,
    get account() {
      return payload?.user
    },
    get state() {
      return payload?.state
    },
    get version() {
      return version
    },
    init(user, state) {
      if (payload) throw Error('已初始化')
      commit({ user, state })
    },
    save(state) {
      commit({ ...payload, state })
    },
    password(user) {
      commit({ ...payload, user })
    },
    close() {
      db.close()
    },
  }
}
