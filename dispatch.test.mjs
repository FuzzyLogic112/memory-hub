import { test } from 'node:test'
import assert from 'node:assert/strict'
import { management } from './management.mjs'
import { dispatch } from './dispatch.mjs'
async function setup() {
  const db = management({
    state: {
      projects: [{ id: 'SAMPLE', title: 'Test', records: [] }],
      agents: [],
    },
    save: async () => {},
  })
  const admin = (action, x = {}) => db.mutate('SAMPLE', { action, ...x })
  const headers = {}
  for (const [agent_id, mode] of Object.entries({
    a: 'work',
    b: 'work',
    c: 'work',
    reader: 'read',
    reviewer: 'review',
  })) {
    const { key } = await admin('add', {
      days: 2,
      agent_id,
      access: { SAMPLE: mode },
      provider: 'Agent',
      role: 'test',
    })
    headers[agent_id] = 'Bearer ' + key
  }
  const call = (agent, name, x = {}) =>
    db
      .scope('SAMPLE')
      .duo.call('hub_' + name, db.authenticate(headers[agent]), {
        project_id: 'SAMPLE',
        ...x,
      })
  const workspace = (agent) => call(agent, 'get_workspace')
  const create = async (run_at) =>
    (
      await admin('task', {
        title: 'A',
        summary: 'test',
        assignee: 'a',
        run_at,
      })
    ).task_id
  return { db, admin, call, workspace, create }
}
test('V4.1 recipient accepts once, receives ownership and starts fresh, never approves', async () => {
  const { call, create, admin, workspace } = await setup()
  const task_id = await create()
  await call('a', 'report_progress', {
    task_id,
    percent: '100',
    status: 'done',
    summary: 'done',
  })
  const { id: handoff_id } = await call('a', 'submit_handoff', {
    task_id,
    recipient: 'b',
    summary: 'test',
  })
  assert.equal((await workspace('a')).inbox.pending.length, 0)
  assert.equal((await workspace('b')).inbox.pending[0].transfer, true)
  assert.equal((await workspace('reader')).inbox, undefined)
  assert.equal((await workspace('reviewer')).inbox, undefined)
  await assert.rejects(call('c', 'accept_handoff', { task_id, handoff_id }))
  const accept = () => call('b', 'accept_handoff', { task_id, handoff_id })
  const results = await Promise.allSettled([accept(), accept()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const w = await workspace('b')
  assert.equal(w.tasks[0].assignee, 'b')
  assert.equal(w.tasks[0].accepted, false)
  assert.equal(w.tasks[0].percent, undefined)
  assert.equal(w.inbox.pending.length, 0)
  assert.equal(w.inbox.ready[0].task_id, task_id)
  assert.equal((await workspace('a')).inbox.receipts[0].handoff_id, handoff_id)
  await call('b', 'report_progress', {
    task_id,
    percent: '10',
    status: 'blocked',
    summary: 'test',
  })
  assert.equal((await workspace('b')).inbox.alerts[0].kind, 'blocked')
  const report = await call('reviewer', 'submit_report', {
    task_id,
    verdict: 'pass',
    summary: 'test',
    evidence: 'test',
  })
  assert.equal((await workspace('b')).tasks[0].state, 'review')
  await admin('decision', { target: report.id, decision: 'approve' })
  assert.equal((await workspace('b')).tasks[0].state, 'approved')
})
test('V4.1 new assignments, cancellation, inactive senders and superseding transfers invalidate claims', async () => {
  const { call, create, admin, workspace } = await setup()
  const task_id = await create()
  const send = async (agent = 'a', recipient = 'b') =>
    (
      await call(agent, 'submit_handoff', {
        task_id,
        recipient,
        summary: 'test',
      })
    ).id
  const accept = (handoff_id) =>
    call('b', 'accept_handoff', { task_id, handoff_id })
  const old = await send()
  await send('a', 'c')
  await assert.rejects(accept(old))
  const cancelled = await send()
  await admin('cancel', { task_id, target: cancelled })
  await assert.rejects(accept(cancelled))
  const inactive = await send()
  await admin('toggle', { agent_id: 'a' })
  await assert.rejects(accept(inactive))
  await admin('toggle', { agent_id: 'a' })
  const replaced = await send()
  await admin('assign', { task_id, assignee: 'c' })
  await assert.rejects(accept(replaced))
  const info = await send()
  await accept(info)
  assert.equal((await workspace('a')).tasks[0].assignee, 'c')
  await admin('handoff', { task_id, recipient: 'b', summary: 'test' })
  await accept((await workspace('b')).inbox.pending[0].handoff_id)
  assert.equal((await workspace('a')).tasks[0].assignee, 'b')
})
test('V4.1 delayed dispatch uses current time and permission, and can be rescheduled', async () => {
  const { call, create, admin, workspace, db } = await setup()
  await assert.rejects(create(Date.now() - 1000))
  const at = Date.now() + 3600000
  const task_id = await create(at)
  const w = await workspace('a')
  assert.equal(w.tasks[0].state, 'scheduled')
  assert.equal(w.inbox.ready.length, 0)
  await assert.rejects(
    admin('handoff', { task_id, recipient: 'b', summary: 's' }),
  )
  await assert.rejects(
    call('a', 'report_progress', {
      task_id,
      percent: '5',
      status: 'running',
      summary: 's',
    }),
  )
  assert.equal(dispatch(w.tasks, w.records, ['a'], at - 1).ready.length, 0)
  assert.equal(
    dispatch(w.tasks, w.records, ['a'], at).ready[0].task_id,
    task_id,
  )
  assert.equal(dispatch(w.tasks, w.records, [], at).alerts[0].kind, 'inactive')
  await admin('assign', { task_id, assignee: 'b' })
  assert.equal((await workspace('b')).inbox.ready.length, 1)
  await admin('project', { id: 'ISOLATED', title: 'B', summary: 'test' })
  assert.equal((await db.snapshot('ISOLATED')).workspace.queue.ready.length, 0)
  await assert.rejects(call('a', 'get_workspace', { project_id: 'ISOLATED' }))
})
test('pre-v4 acknowledgements leave the existing assignee intact', () => {
  const task = { task_id: 'a', agent: 'old' }
  dispatch(
    [task],
    [{ task_id: 'a', kind: 'accepted', agent: 'new' }],
    ['old', 'new'],
  )
  assert.equal(task.assignee, 'old')
})
