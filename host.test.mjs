import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { application } from './host.mjs'
import { mirror } from './backup.mjs'
import { restore, openStore } from './storage.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const pass = () => randomBytes(18).toString('hex')
const cleanups = new WeakMap()
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hub5-测试-'))
  if (!cleanups.has(t)) {
    const stops = new Set()
    cleanups.set(t, stops)
    t.after(async () => {
      for (const stop of stops) await stop()
    })
  }
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function boot(t, dir, opts = {}) {
  const { createServer } = await import('node:net')
  const portFinder = createServer().listen(0, '127.0.0.1')
  await once(portFinder, 'listening')
  const port = portFinder.address().port
  await new Promise((r) => portFinder.close(r))
  const env = {
    HUB_DATA_DIR: dir,
    HUB_PORT: String(port),
    HUB_SETUP_CODE: pass(),
    ...opts,
  }
  const app = application(env)
  app.server.listen(port, '127.0.0.1')
  await once(app.server, 'listening')
  const stop = async () => {
    if (app.server.listening) {
      app.server.close()
      await once(app.server, 'close')
    }
  }
  cleanups.get(t).add(stop)
  const target = 'http://127.0.0.1:' + app.server.address().port
  let cookie = ''
  const request = async (path, x, custom = {}) => {
    const r = await fetch(target + path, {
      method: x ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        Host: app.origin.split('//')[1],
        Cookie: cookie,
        ...(x
          ? {
              Origin: app.origin,
              'Content-Type': 'application/json',
              'X-Hub-Action': 'confirm',
            }
          : {}),
        ...custom,
      },
      body: x ? JSON.stringify(x) : undefined,
    })
    const set = r.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    return r
  }
  return { app, stop, request, target, code: env.HUB_SETUP_CODE }
}
test('first run, local owner, ACL, live MCP, SQLite restart and credential-free migration', async (t) => {
  const dir = await temp(t)
  const { request: r, code, stop, target } = await boot(t, dir)
  const user = { name: '测试用户', password: pass() }
  const init = { ...user, code, id: 'WORK', title: '我的第一个项目' }
  assert.equal((await r('/admin/data')).status, 401)
  assert.equal((await r('/auth/setup', { ...init, code: 'wrong' })).status, 403)
  assert.equal((await r('/auth/setup', init)).status, 200)
  assert.equal((await r('/auth/setup', init)).status, 409)
  assert.equal(
    (
      await r(
        '/admin/manage',
        { action: 'project', id: 'TEST', title: 'test', summary: 'hello' },
        { Origin: 'https://evil.example' },
      )
    ).status,
    403,
  )
  const start = await (await r('/admin/data')).json()
  assert.equal(start.status.project_id, 'WORK')
  assert.equal(start.agents.length, 0)
  const add = await r('/admin/manage', {
    action: 'add',
    agent_id: 'assistant',
    provider: 'TEST',
    role: '测试',
    days: 30,
    access: { WORK: 'work' },
  })
  const { key } = await add.json()
  assert.ok(key)
  const c = new Client({ name: 'hub-test', version: '1' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(target + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + key } },
    }),
  )
  const call = (name, args = {}) =>
    c.callTool({ name: 'hub_' + name, arguments: args })
  for (const k of [
    'whoami',
    'list_projects',
    'get_context',
    'list_tasks',
    'get_workspace',
  ]) {
    const res = await call(
      k,
      k === 'whoami' || k === 'list_projects' ? {} : { project_id: 'WORK' },
    )
    assert.ok(!res.isError)
  }
  assert.equal(
    (await (await r('/admin/check/assistant')).json()).state,
    'passed',
  )
  assert.ok((await call('get_workspace', { project_id: 'OTHER' })).isError)
  const { task_id } = (
    await call('create_task', {
      project_id: 'WORK',
      title: '打包',
      summary: '测试',
    })
  ).structuredContent
  assert.ok(
    (
      await call('append_memory', {
        project_id: 'WORK',
        task_id,
        summary: '仅用于本机测试',
      })
    ).structuredContent,
  )
  assert.equal(
    (await call('list_tasks', { project_id: 'WORK' })).structuredContent.tasks
      .length,
    1,
  )
  await c.close()
  const phrase = pass()
  const bytes = Buffer.from(
    await (await r('/auth/export', { phrase })).arrayBuffer(),
  )
  assert.ok(!bytes.includes('打包'))
  const file = bytes.toString('base64')
  await assert.rejects(restore(file, pass()))
  const restored = await restore(file, phrase)
  assert.equal(restored.agents[0].digest, undefined)
  assert.equal(restored.agents[0].paused, true)
  await stop()
  const raw = await readFile(join(dir, 'hub.sqlite'))
  assert.ok(!raw.includes(key) && !raw.includes('仅用于本机测试'))
  const { request: r2, stop: stop2 } = await boot(t, dir)
  assert.equal((await r2('/auth/login', user)).status, 200)
  assert.equal(
    (await (await r2('/admin/data')).json()).workspace.records.length,
    2,
  )
  assert.equal((await r2('/auth/logout', {})).status, 204)
  assert.equal((await r2('/admin/data')).status, 401)
  await stop2()
  const restoredApp = await boot(t, await temp(t))
  assert.equal(
    (
      await restoredApp.request('/auth/setup', {
        ...user,
        file,
        phrase,
        code: restoredApp.code,
      })
    ).status,
    200,
  )
  assert.equal(
    (await (await restoredApp.request('/admin/data')).json()).workspace.records
      .length,
    2,
  )
  const denied = await fetch(restoredApp.target + '/api/v1/tools/hub_whoami', {
    method: 'POST',
    body: '{}',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
    },
  })
  assert.equal(denied.status, 401)
  await restoredApp.stop()
})
test('Encrypted backup requires private repository and stores no credentials', async () => {
  const state = {
    projects: [{ id: 'WORK', title: 'Title', summary: '', records: [] }],
    agents: [],
  }
  const env = {
    HUB_BACKUP_TOKEN: pass(),
    HUB_BACKUP_PASSWORD: pass(),
    HUB_BACKUP_REPO: 'demo/private',
  }
  let writes = 0,
    privateRepo = false
  const m = mirror(env, { version: 1, state }, async (url, opt) => {
    if (opt.method === 'PUT') {
      writes++
      assert.deepEqual(
        await restore(JSON.parse(opt.body).content, env.HUB_BACKUP_PASSWORD),
        { projects: [{ ...state.projects[0], repo: undefined }], agents: [] },
      )
      return Response.json({})
    }
    if (url.includes('/contents/')) return new Response(null, { status: 404 })
    return Response.json({ private: privateRepo })
  })
  assert.equal(await m.sync(), false)
  assert.equal(writes, 0)
  privateRepo = true
  assert.equal(await m.sync(), true)
  await m.sync()
  assert.equal(writes, 1)
})
test('SQLite OAuth tickets survive restart with single-use atomic consumption', async (t) => {
  const d = await temp(t)
  const a = openStore(d)
  a.tickets.set('id', 'ticket', 'EX', 120)
  a.close()
  const b = openStore(d)
  try {
    assert.equal(b.tickets.get('id'), 'ticket')
    assert.equal(b.tickets.call('GETDEL', 'id'), 'ticket')
    assert.equal(b.tickets.call('GETDEL', 'id'), undefined)
    assert.equal(b.tickets.set('id', 'x', 'EX', 30, 'XX'), null)
  } finally {
    b.close()
  }
})

test('Independent agents share work across a handoff and stay inside their project', async (t) => {
  const { request: r, code, target } = await boot(t, await temp(t))
  assert.equal(
    (
      await r('/auth/setup', {
        code,
        name: 'owner',
        password: pass(),
        id: 'ONE',
        title: '项目一',
      })
    ).status,
    200,
  )
  const manage = async (x) => {
    const result = await r('/admin/manage', x)
    assert.equal(result.status, 200)
    return result.json()
  }
  await manage({
    action: 'project',
    id: 'TWO',
    title: '项目二',
    summary: '单独维护',
  })
  async function member(agent_id, access) {
    const { key } = await manage({
      action: 'add',
      agent_id,
      access,
      role: '成员',
      provider: 'DEMO',
      days: 1,
    })
    return async (name, args = {}, expected = 200) => {
      const res = await fetch(target + '/api/v1/tools/hub_' + name, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key,
        },
        body: JSON.stringify(args),
      })
      assert.equal(res.status, expected, name)
      if (expected === 200) return res.json()
    }
  }
  const a = await member('worker-a', { ONE: 'work' })
  const b = await member('worker-b', { ONE: 'work', TWO: 'read' })
  const c = await member('reader', { TWO: 'read' })
  const previous = (await b('list_projects')).projects
  assert.equal(previous.length, 2)
  const project_id = 'ONE'
  const { task_id } = await a('create_task', {
    project_id,
    title: '任务测试',
    summary: '接力验证',
  })
  const args = { project_id, task_id }
  await a('append_memory', { ...args, summary: '共享样例' })
  await a('submit_handoff', {
    ...args,
    recipient: 'worker-b',
    summary: '交接样例',
  })
  const w = await b('get_workspace', { project_id })
  assert.ok(w.records.some((e) => e.summary === '共享样例'))
  const handoff_id = w.inbox.pending[0].handoff_id
  await b('accept_handoff', { ...args, handoff_id })
  const context = await a('get_context', { project_id })
  assert.equal(context.tasks[0].owner, 'worker-b')
  assert.notEqual(context.revision, previous[0].revision)
  assert.equal(
    (await c('get_context', { project_id: 'TWO' })).revision,
    previous[1].revision,
  )
  await a('get_workspace', { project_id: 'TWO' }, 403)
  await c('get_workspace', { project_id }, 403)
  await b(
    'create_task',
    { project_id: 'TWO', title: '只读', summary: '不可创建' },
    403,
  )
  await manage({ action: 'toggle', agent_id: 'worker-b' })
  await b('whoami', {}, 401)
})
