import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectivity } from './connectivity.mjs'

test('Connection checks exclude old results, stale roles, other instances and late calls', () => {
  let now = 2000000000000
  const observer = connectivity(() => now)
  const member = {
    agent_id: 'target',
    mode: 'work',
    enabled: true,
    expires: now + 86400000,
  }
  const read = (since, user = member) =>
    observer.inspect('P1', user, 1, null, since)
  const info = {
    channel: 'MCP · Bearer',
    epoch: 1,
    mode: 'work',
    projects: [{ project_id: 'P1', mode: 'work' }],
    managed: true,
  }
  const mark = (name) => observer.record('target', name, '成功', 'P1', info)
  const baseline = read()
  for (const s of baseline.steps) mark(s.name)
  assert.equal(read().state, 'passed')
  assert.equal(read('', { ...member, mode: 'read' }).state, 'waiting')
  assert.equal(read('', { ...member, enabled: false }).state, 'unauthorized')
  assert.equal(read('', { ...member, agent_id: 'other' }).state, 'waiting')
  assert.equal(read('', { ...member, expires: now }).state, 'expired')
  const fresh = read().marker
  assert.equal(read(fresh).state, 'waiting')
  mark('hub_whoami')
  assert.equal(read(fresh).state, 'partial')
  now += 600001
  for (const s of baseline.steps.slice(1)) mark(s.name)
  assert.equal(read(fresh).state, 'timeout')
  assert.equal(read().state, 'partial')
  assert.equal(
    connectivity(() => now).inspect('P1', member, 1, null, fresh).state,
    'reset',
  )
})
