// Project-local projection over the journal in reverse commit order.
// Pre-v4 acknowledgements have no assignee and never change ownership.
export function dispatch(
  tasks,
  records,
  workers,
  now = Date.now(),
  isRoutable = () => true,
) {
  const pending = [],
    alerts = [],
    stale = []
  const active = new Set(workers)
  for (const t of tasks) {
    const rows = records.filter((e) => e.task_id === t.task_id)
    const index = rows.findIndex(
      (e) =>
        e.kind === 'assign' ||
        e.kind === 'task' ||
        (e.kind === 'accepted' && e.assignee),
    )
    const anchor = rows[index]
    t.assignee = anchor?.assignee || t.assignee || t.agent
    t.run_at = anchor?.run_at || 0
    const current = index < 0 ? rows : rows.slice(0, index)
    const last = current.find(
      (e) =>
        (e.agent === t.assignee && e.kind === 'progress') ||
        e.kind === 'report' ||
        (e.kind === 'decision' && e.target_kind === 'report'),
    )
    t.state = t.accepted
      ? 'approved'
      : t.run_at > now
        ? 'scheduled'
        : last?.kind === 'report'
          ? last.verdict === 'fail'
            ? 'failed'
            : 'review'
          : last?.kind === 'decision'
            ? 'ready'
            : last?.status || 'ready'
    if (last?.kind === 'progress') {
      t.percent = last.percent
      t.progress_id = last.id
    }
    if (t.accepted) continue
    const item = { task_id: t.task_id, agent: t.assignee }
    if (!active.has(t.assignee)) alerts.push({ ...item, kind: 'inactive' })
    if (['failed', 'blocked', 'review', 'done'].includes(t.state))
      alerts.push({ ...item, kind: t.state })
    const settled = new Set(
      rows
        .filter((e) => ['accepted', 'cancel'].includes(e.kind))
        .map((e) => e.handoff_id),
    )
    const recent = new Set(current)
    let replaced = false
    for (const h of rows) {
      if (h.kind !== 'handoff') continue
      const outdated =
        !recent.has(h) ||
        (h.transfer && replaced) ||
        (h.agent !== 'admin' && !active.has(h.agent)) ||
        !active.has(h.recipient) ||
        (h.required_capabilities && !isRoutable(h))
      if (h.transfer) replaced = true
      if (settled.has(h.id)) continue
      if (outdated) {
        stale.push(h.id)
        continue
      }
      pending.push({
        task_id: t.task_id,
        handoff_id: h.id,
        from: h.agent,
        recipient: h.recipient,
        transfer: !!h.transfer,
        time: h.time,
      })
    }
  }
  const ready = tasks
    .filter((t) => t.state === 'ready' && active.has(t.assignee))
    .map((t) => ({ task_id: t.task_id, agent: t.assignee, run_at: t.run_at }))
  return { ready, pending, alerts, stale }
}
export function inbox(queue, records, agent, task) {
  const matches = (e) => !task || e.task_id === task
  return {
    ready: queue.ready.filter((e) => e.agent === agent && matches(e)),
    pending: queue.pending.filter((e) => e.recipient === agent && matches(e)),
    alerts: queue.alerts.filter((e) => e.agent === agent && matches(e)),
    receipts: records
      .filter(
        (e) => e.kind === 'accepted' && e.recipient === agent && matches(e),
      )
      .slice(0, 20)
      .map(({ id, task_id, agent, handoff_id, time, assignee }) => ({
        id,
        task_id,
        agent,
        handoff_id,
        time,
        assignee,
      })),
  }
}
