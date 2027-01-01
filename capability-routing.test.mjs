import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { management } from './management.mjs'
import { listener } from './server.mjs'

const routingTools = [
  'register_capabilities',
  'list_capabilities',
  'route_task',
]

async function setup(t) {
  const db = management({
    state: {
      projects: [
        { id: 'ATLAS', title: 'Atlas test', records: [] },
        { id: 'SIDE', title: 'Side test', records: [] },
      ],
      agents: [],
    },
    save: async () => new Promise((resolve) => setTimeout(resolve, 30)),
  })
  const admin = (action, args) => db.mutate('ATLAS', { action, ...args })
  const grants = {}
  const access = {
    owner: { ATLAS: 'work', SIDE: 'read' },
    blender: { ATLAS: 'work' },
    cloud: { ATLAS: 'work' },
    other: { SIDE: 'work' },
    reader: { ATLAS: 'read' },
    reviewer: { ATLAS: 'review' },
  }
  for (const [agent_id, projectAccess] of Object.entries(access)) {
    const { key } = await admin('add', {
      agent_id,
      provider: 'Test',
      role: 'Test grant',
      days: 1,
      access: projectAccess,
    })
    grants[agent_id] = key
  }

  const server = listener(db)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const clients = []
  t.after(async () => {
    for (const client of clients) await client.close()
    await new Promise((resolve) => { server.close(resolve) })
  })
  const auth = (agent) => ({ Authorization: 'Bearer ' + grants[agent] })
  const call = async (agent, operation, args = {}) => {
    const response = await fetch(baseUrl + '/api/v1/tools/hub_' + operation, {
      method: 'POST',
      headers: { ...auth(agent), 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: 'ATLAS', ...args }),
    })
    return {
      status: response.status,
      body: response.headers.get('content-type')?.includes('application/json')
        ? await response.json()
        : null,
    }
  }
  const success = async (agent, operation, args) => {
    const result = await call(agent, operation, args)
    assert.equal(result.status, 200, operation + ' must succeed: ' + JSON.stringify(result.body))
    return result.body
  }
  const tools = async (agent) => {
    const client = new Client({ name: 'capability-test', version: '1' })
    clients.push(client)
    await client.connect(
      new StreamableHTTPClientTransport(new URL(baseUrl + '/mcp'), {
        requestInit: { headers: auth(agent) },
      }),
    )
    return (await client.listTools()).tools.map(({ name }) => name)
  }
  const makeTask = async () =>
    (await admin('task', {
      title: 'Render sample',
      summary: 'Render a synthetic scene',
      assignee: 'owner',
    })).task_id

  return { admin, call, grants, makeTask, success, tools }
}

test('capability routing is scoped, transfers an assigned task once, and uses existing reports', async (t) => {
  const { call, makeTask, success, tools } = await setup(t)
  const task_id = await makeTask()
  const request = {
    task_id,
    environment: 'local',
    capabilities: 'blender,ffmpeg',
    summary: 'Render a synthetic scene',
  }
  const workTools = await tools('owner')
  for (const name of routingTools) assert.ok(workTools.includes('hub_' + name))
  for (const role of ['reader', 'reviewer']) {
    const catalog = await tools(role)
    for (const [name, args] of [
      ['register_capabilities', { environment: 'local', capabilities: 'blender' }],
      ['list_capabilities', {}],
      ['route_task', request],
    ]) {
      assert.ok(!catalog.includes('hub_' + name), role + ' tool catalog')
      assert.equal((await call(role, name, args)).status, 403, role + ' request')
    }
  }

  assert.equal((await success('owner', 'route_task', request)).status, 'waiting')
  for (const args of [
    { environment: 'public', capabilities: 'blender' },
    { environment: 'local', capabilities: '../blender' },
    { environment: 'local', capabilities: 'blender,,ffmpeg' },
  ]) assert.equal((await call('blender', 'register_capabilities', args)).status, 403)
  const profile = await success('blender', 'register_capabilities', {
    environment: 'local',
    capabilities: 'ffmpeg, blender, ffmpeg',
  })
  assert.equal(profile.agent_id, 'blender')
  assert.equal(profile.environment, 'local')
  assert.deepEqual([...profile.capabilities].sort(), ['blender', 'ffmpeg'])
  const expiry = typeof profile.expires_at === 'number'
    ? profile.expires_at
    : Date.parse(profile.expires_at)
  assert.ok(expiry > Date.now() && expiry <= Date.now() + 300000)

  await success('cloud', 'register_capabilities', {
    environment: 'cloud',
    capabilities: 'blender,ffmpeg',
  })
  await success('other', 'register_capabilities', {
    project_id: 'SIDE',
    environment: 'local',
    capabilities: 'blender,ffmpeg',
  })
  const directory = await success('blender', 'list_capabilities')
  assert.deepEqual(directory.agents.map(({ agent_id }) => agent_id).sort(), ['blender', 'cloud'])
  assert.equal((await call('blender', 'list_capabilities', { project_id: 'SIDE' })).status, 403)
  assert.equal((await call('owner', 'list_capabilities', { project_id: 'SIDE' })).status, 403)
  assert.equal((await call('other', 'route_task', request)).status, 403)
  assert.equal((await call('cloud', 'route_task', request)).status, 403)
  assert.equal(
    (await success('owner', 'route_task', { ...request, capabilities: 'trendradar' })).status,
    'waiting',
  )

  const [first, second] = await Promise.all([
    success('owner', 'route_task', request),
    success('owner', 'route_task', request),
  ])
  const rows = [first, second].filter(({ kind }) => kind === 'handoff')
  assert.equal(rows.length, 1)
  const [handoff] = rows
  const { id: handoff_id } = handoff
  const pending = [first, second].find(({ status }) => status === 'pending')
  assert.equal(pending?.handoff_id, handoff_id)
  assert.equal(handoff.recipient, 'blender')
  assert.equal((await call('cloud', 'accept_handoff', { task_id, handoff_id })).status, 403)
  const accepted = await success('blender', 'accept_handoff', { task_id, handoff_id })
  assert.equal(accepted.kind, 'accepted')
  assert.equal(accepted.assignee, 'blender')
  assert.equal((await call('blender', 'accept_handoff', { task_id, handoff_id })).status, 403)
  const report = await success('blender', 'submit_report', {
    task_id,
    verdict: 'pass',
    summary: 'Synthetic scene rendered',
    evidence: 'Test rendering completed',
  })
  assert.equal(report.kind, 'report')
  assert.equal(report.task_id, task_id)
})

test('expired, paused and rotated capability registrations stop being routable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { admin, call, grants, makeTask, success } = await setup(t)
  const register = () => success('blender', 'register_capabilities', {
    environment: 'local',
    capabilities: 'blender',
  })
  const task_id = await makeTask()
  const request = { task_id, capabilities: 'blender', summary: 'Render a scene' }
  const eligible = async () => (await success('owner', 'list_capabilities')).agents
  await register()
  assert.equal((await eligible()).length, 1)
  t.mock.timers.tick(300001)
  assert.deepEqual(await eligible(), [])
  assert.equal((await success('owner', 'route_task', request)).status, 'waiting')

  await register()
  await admin('toggle', { agent_id: 'blender' })
  assert.deepEqual(await eligible(), [])
  assert.equal((await call('blender', 'list_capabilities')).status, 401)
  await admin('toggle', { agent_id: 'blender' })
  assert.deepEqual(await eligible(), [])
  await register()

  const stale = await success('owner', 'route_task', request)
  assert.equal(stale.recipient, 'blender')
  const rotated = await admin('rotate', { agent_id: 'blender', days: 1 })
  assert.equal((await call('blender', 'list_capabilities')).status, 401)
  assert.deepEqual(await eligible(), [])
  assert.equal((await success('owner', 'route_task', request)).status, 'waiting')
  grants.blender = rotated.key
  await register()
  assert.equal((await call('blender', 'accept_handoff', { task_id, handoff_id: stale.id })).status, 403)
  const replacement = await success('owner', 'route_task', request)
  assert.equal(replacement.recipient, 'blender')
  assert.notEqual(replacement.id, stale.id)
})
