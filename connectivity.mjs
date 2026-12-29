import { randomUUID } from 'node:crypto'

const tests = [
  'hub_whoami',
  'hub_list_projects',
  'hub_get_context',
  'hub_list_tasks',
  'hub_get_workspace',
]
const duration = 10 * 60 * 1000

// Observe authenticated tool results only. Never retain headers, arguments,
// result bodies or OAuth tokens. No model calls or simulated agent requests.
export function connectivity(now = Date.now) {
  const boot = randomUUID()
  let sequence = 0
  const groups = new Map()
  function record(agent, action, result, project, info) {
    if (!info || !tests.includes(action)) return
    const scope =
      tests.indexOf(action) < 2 && result === '成功'
        ? info.projects
        : [{ project_id: project, mode: info.mode }]
    const sample = { at: now(), ok: result === '成功', seq: ++sequence }
    for (const { project_id, mode } of scope) {
      const key = JSON.stringify([
        agent,
        project_id,
        mode,
        info.epoch,
        info.link,
        info.channel,
        info.managed,
      ])
      const bucket = groups.get(key) || {
        agent,
        project: project_id,
        mode,
        epoch: info.epoch,
        link: info.link,
        channel: info.channel,
        managed: info.managed,
        results: {},
      }
      bucket.results[action] = sample
      bucket.last = sample.at
      groups.delete(key)
      groups.set(key, bucket)
      if (groups.size > 400) groups.delete(groups.keys().next().value)
    }
  }
  function inspect(
    project,
    agent,
    epoch,
    connections,
    since = '',
    selectedLink,
  ) {
    const time = now()
    const [prior, seq, at] = since.split('.')
    const start = Number(at),
      boundary = Number(seq)
    const marker = boot + '.' + sequence + '.' + time
    const reset =
      !!since &&
      (prior !== boot ||
        !Number.isSafeInteger(boundary) ||
        boundary > sequence ||
        boundary < 0 ||
        !Number.isSafeInteger(start) ||
        start > time ||
        start < 0)
    const cutoff = since ? start : time - duration
    const until = since && !reset ? start + duration : null
    let status = !agent.enabled
      ? 'unauthorized'
      : agent.paused
        ? 'paused'
        : agent.expires <= time
          ? 'expired'
          : 'enabled'
    const links = (connections?.links || []).filter(
      (l) =>
        (!selectedLink || l.id === selectedLink) &&
        l.agent === agent.agent_id &&
        l.mode === agent.mode &&
        l.until > time,
    )
    if (status === 'enabled' && selectedLink && !links.some((l) => !l.paused))
      status = 'disconnected'
    const candidates = []
    let last = null
    for (const [key, g] of groups) {
      if (g.last < time - 86400000) {
        groups.delete(key)
        continue
      }
      if (
        g.project !== project ||
        g.agent !== agent.agent_id ||
        (g.mode !== agent.mode && g.managed) ||
        g.epoch !== epoch ||
        status !== 'enabled'
      )
        continue
      const link = g.link && links.find((l) => l.id === g.link && !l.paused)
      if ((selectedLink || g.link) && !link) continue
      const rows = Object.values(g.results).filter(
        (e) => e.ok && e.at >= time - 86400000,
      )
      for (const e of rows) last = Math.max(last || 0, e.at)
      if (reset) continue
      const steps = tests.map((name) => {
        const step = g.results[name]
        if (
          !step ||
          step.at < cutoff ||
          (since && (step.seq <= boundary || step.at > until))
        )
          return { name }
        return { name, ok: step.ok, at: step.at }
      })
      const latest = Math.max(...steps.map((s) => s.at || 0))
      if (latest)
        candidates.push({
          steps,
          latest,
          channel: g.channel,
          origin: link?.origin,
          expires: link?.until,
          managed: g.managed,
        })
    }
    // Never combine multiple connections into one passing checklist.
    const best = candidates.sort((a, b) => b.latest - a.latest)[0]
    const steps = best?.steps || tests.map((name) => ({ name }))
    const passed = best?.managed === true && steps.every((s) => s.ok === true)
    const rejected = steps.some((s) => s.ok === false)
    const state =
      status !== 'enabled'
        ? status
        : reset
          ? 'reset'
          : passed
            ? 'passed'
            : until && time >= until
              ? 'timeout'
              : rejected
                ? 'rejected'
                : best
                  ? 'partial'
                  : 'waiting'
    return {
      project,
      agent: agent.agent_id,
      mode: agent.mode,
      expires: agent.expires,
      marker,
      time,
      until,
      status,
      state,
      last,
      steps,
      channel: best?.channel,
      origin: best?.origin,
      connectionExpires: best?.expires,
      limited: best?.managed === false,
      oauth: connections
        ? {
            active: links.filter((l) => !l.paused).length,
            paused: links.filter((l) => l.paused).length,
          }
        : null,
    }
  }
  return { record, inspect }
}
