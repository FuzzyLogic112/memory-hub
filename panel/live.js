// Loaded before app.js. The live endpoint never refreshes session expiry.
let polling = false
async function syncLive() {
  if (polling || !data || document.hidden) return
  const n = generation
  polling = true
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    let res
    try {
      res = await fetch('/admin/live', {
        headers: {
          'X-Hub-Project': currentProject,
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        redirect: 'error',
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeout)
    }
    if (n !== generation) return
    if (res.status === 401) return login('会话已过期，请重新登录')
    if (!res.ok) throw Error()
    const next = await res.json()
    if (n !== generation) return
    if (next.revision !== data.revision) {
      await refresh()
      return
    }
    const changed =
      data.liveKey !== JSON.stringify(next) ||
      data.stale ||
      Math.floor(data.syncAt / 30000) !== Math.floor(Date.now() / 30000)
    Object.assign(data, next, {
      syncAt: Date.now(),
      stale: false,
      liveKey: JSON.stringify(next),
    })
    if (changed) content()
    else if ($('#sync')) $('#sync').textContent = syncLabel()
  } catch {
    if (n === generation && data) {
      data.stale = true
      content()
    }
  } finally {
    polling = false
  }
}
function syncLabel() {
  const at = data.syncAt
    ? new Date(data.syncAt).toLocaleTimeString('zh-CN')
    : ''
  return data.stale
    ? '同步中断 · 自动重试 ' + at
    : at
      ? '每 5 秒更新 · ' + at
      : '正在同步…'
}
function newest(rows, key) {
  const seen = new Set()
  return rows.filter((r) => {
    const id = key(r)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}
function liveBoard(full = false) {
  const reports = data.reports || [],
    git = data.github || []
  const latest = newest(
    reports.filter((r) => r.kind === 'progress'),
    (r) => r.task_id + '/' + r.agent,
  )
  const states = {
    running: '执行中',
    blocked: '受阻',
    failed: '失败',
    review: '待人工确认',
    done: '已完成',
  }
  const alerts = []
  for (const r of latest) {
    const task = data.workspace?.tasks.find((t) => t.task_id === r.task_id)
    if (
      task &&
      (task.accepted ||
        (task.assignee === r.agent && task.progress_id !== r.id))
    )
      continue
    const label =
      r.status === 'running' && Date.now() - r.time >= 900000
        ? '15 分钟未更新'
        : r.status !== 'done' && r.status !== 'running'
          ? states[r.status]
          : null
    if (label) alerts.push(r.agent + ' · ' + r.task_id + ' ' + label)
  }
  const runs = newest(
    git.filter((e) => e.type === 'workflow_run'),
    (e) => e.number,
  )
  for (const e of runs)
    if (
      ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(
        e.state,
      )
    )
      alerts.push('Actions #' + e.number + ' · ' + e.state)
  const accepted = new Set(
    reports.filter((r) => r.kind === 'accepted').map((r) => r.handoff_id),
  )
  const sent = reports.filter((r) => r.kind === 'handoff')
  const cancelled = new Set(
    reports.filter((e) => e.kind === 'cancel').map((e) => e.handoff_id),
  )
  const pending = sent.filter((r) =>
    data.workspace?.queue
      ? data.workspace.queue.pending.some((e) => e.handoff_id === r.id)
      : !accepted.has(r.id) && !cancelled.has(r.id),
  )
  const visible = (r) =>
    matches(r.agent, r.recipient, r.task_id, r.summary, states[r.status])
  function progress(r) {
    return (
      '<div class="update"><div class="bar"><b>' +
      esc(r.agent) +
      ' · ' +
      esc(r.task_id) +
      '</b><strong>' +
      states[r.status] +
      ' ' +
      r.percent +
      '%</strong></div><progress max="100" value="' +
      r.percent +
      '"></progress><div>' +
      esc(r.summary) +
      '</div><small>' +
      time(r.time) +
      ' · 实例自报</small></div>'
    )
  }
  function handoff(r) {
    return (
      '<div class="update"><div class="bar"><b>' +
      esc(r.agent) +
      ' → ' +
      esc(r.recipient) +
      '</b>' +
      pill(
        cancelled.has(r.id)
          ? '已撤回'
          : accepted.has(r.id)
            ? '已接收'
            : '待接收',
        accepted.has(r.id),
      ) +
      '</div><p>' +
      esc(r.summary) +
      '</p><small>' +
      esc(r.task_id) +
      ' · ' +
      time(r.time) +
      '</small></div>'
    )
  }
  function activity(e) {
    const [title, path] =
      e.type === 'push'
        ? ['主分支提交 ' + e.sha.slice(0, 8), '/commit/' + e.sha]
        : e.type === 'pull_request'
          ? ['PR #' + e.number + ' · ' + e.state, '/pull/' + e.number]
          : e.type === 'workflow_run'
            ? [
                'Actions #' + e.number + ' · ' + e.state,
                '/actions/runs/' + e.number,
              ]
            : ['Webhook 已连接', '']
    return (
      '<div class="bar update">' +
      link(data.project.source_repo + path, title) +
      '<small>' +
      time(e.time) +
      '</small></div>'
    )
  }
  const filtered = latest.filter(visible)
  const head =
    '<section class="box live"><div class="bar"><h2>实时协作</h2><small id="sync">' +
    syncLabel() +
    '</small></div>' +
    (alerts.length
      ? '<div class="notice" role="alert">' +
        alerts
          .slice(0, full ? 200 : 3)
          .map(esc)
          .join('<br>') +
        '</div>'
      : '') +
    (pending.length ? '<p>待接收交接 · ' + pending.length + '</p>' : '') +
    (filtered
      .slice(0, full ? 200 : 3)
      .map(progress)
      .join('') || '<p class="muted">暂无匹配的进度上报</p>')
  if (!full)
    return (
      head +
      '<div class="bar">' +
      (git.length ? activity(git[0]) : '<small>暂无 GitHub 事件</small>') +
      btn('go6', '查看全部', 'chevron-right', 'link') +
      '</div></section>'
    )
  return (
    head +
    '<p class="muted">仅显示当前任务版本。上报与接收不代替人工验收。</p></section>' +
    '<section class="box"><h2>交接记录</h2>' +
    (sent.filter(visible).map(handoff).join('') || empty('暂无交接')) +
    '</section>' +
    '<section class="box"><h2>GitHub · 当前项目仓库</h2><small>管理员可见 · 本次启动后最近 200 条</small>' +
    (git
      .filter((e) => matches(e.type, e.sha, e.state, e.number))
      .map(activity)
      .join('') || empty('暂无匹配事件')) +
    '</section>' +
    '<section class="box"><h2>上报历史</h2>' +
    reports
      .filter((r) => r.kind === 'progress' && visible(r))
      .map(progress)
      .join('') +
    '</section>'
  )
}
setInterval(syncLive, 5000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncLive()
})

const decisionLabels = { approve: '批准', return: '退回', reopen: '重新打开' }
function duoPage() {
  const { tasks = [], records = [] } = data.workspace || {}
  const decisions = new Map(),
    latest = new Map()
  for (const e of records) {
    if (e.kind === 'decision' && !decisions.has(e.target))
      decisions.set(e.target, e.action)
    if (e.kind === 'report' && !latest.has(e.task_id))
      latest.set(e.task_id, e.id)
  }
  const accepted = new Set(
    tasks.filter((t) => t.accepted).map((t) => t.task_id),
  )
  const actionButton = (action, e) =>
    btn(
      'review:' + action + ':' + e.id,
      decisionLabels[action],
      '',
      action === 'approve' ? 'primary' : 'soft',
    )
  const rows = records.filter(
    (e) =>
      ['task', 'memory', 'report', 'decision'].includes(e.kind) &&
      matches(
        e.agent,
        e.task_id,
        e.title,
        e.summary,
        e.evidence,
        e.verdict,
        e.action,
      ),
  )
  return (
    '<section class="box"><div class="bar"><h2>协作任务 · ' +
    tasks.length +
    '</h2>' +
    btn('backupDuo', '导出记录', 'file-text', 'soft') +
    '</div><p class="muted">记录已保存到本地数据库。批准报告会关闭协作写入，不改动 GitHub 正式记录。</p>' +
    tasks
      .filter((t) => matches(t.task_id, t.title, t.agent))
      .map(
        (t) =>
          '<div class="update"><div class="bar"><b>' +
          esc(t.title) +
          '</b>' +
          pill(t.accepted ? '已验收' : '协作中', t.accepted) +
          '</div><small>' +
          esc(t.task_id) +
          ' · ' +
          esc(t.agent) +
          '</small></div>',
      )
      .join('') +
    '</section>' +
    '<section class="box"><div class="bar"><h2>共享记忆与验收</h2><small>仅管理员可审批</small></div>' +
    (rows
      .map((e) => {
        const kind = {
          task: '任务',
          report: '验收报告',
          memory: '共享记忆',
          decision: '管理员决定',
        }[e.kind]
        const action = decisions.get(e.id),
          closed = accepted.has(e.task_id),
          superseded = e.kind === 'report' && latest.get(e.task_id) !== e.id
        const badge =
          e.kind === 'decision'
            ? decisionLabels[e.action]
            : action
              ? { approve: '已批准', return: '已退回', reopen: '已重新打开' }[
                  action
                ]
              : superseded
                ? '已有新报告'
                : closed
                  ? '未审批'
                  : '待审核'
        const controls =
          e.kind === 'decision' || superseded
            ? ''
            : !action && !closed
              ? actionButton('approve', e) + actionButton('return', e)
              : e.kind === 'report' && action === 'approve' && closed
                ? actionButton('reopen', e)
                : ''
        return (
          '<div class="update"><div class="bar"><b>' +
          kind +
          ' · ' +
          esc(e.agent) +
          '</b>' +
          pill(badge, action === 'approve' || e.kind === 'decision') +
          '</div><small>' +
          esc(e.task_id) +
          ' · ' +
          time(e.time) +
          ' · ' +
          esc((e.target || e.id).slice(0, 8)) +
          '</small>' +
          (e.title ? '<h3>' + esc(e.title) + '</h3>' : '') +
          (e.verdict
            ? '<p>AI 建议 · ' +
              { pass: '通过', fail: '不通过', review: '人工复核' }[e.verdict] +
              '</p>'
            : '') +
          '<p>' +
          esc(e.summary) +
          '</p>' +
          (e.evidence ? '<pre>证据 · ' + esc(e.evidence) + '</pre>' : '') +
          (controls ? '<div class="actions">' + controls + '</div>' : '') +
          '</div>'
        )
      })
      .join('') || empty('暂无匹配记录')) +
    '</section>'
  )
}
async function reviewDuo(action, id) {
  const e = data.workspace?.records.find((r) => r.id === id)
  if (
    !e ||
    !confirm(
      decisionLabels[action] +
        ' ' +
        e.task_id +
        ' · ' +
        e.agent +
        ' 的记录？\n' +
        e.summary +
        (e.kind === 'report' && action === 'approve'
          ? '\n批准后该任务将停止协作写入。'
          : ''),
    )
  )
    return
  await saveChange({ action: 'decision', target: id, decision: action })
}
function backupDuo() {
  if (!data.workspace) return note('请等待同步完成')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data.workspace, null, 2)], {
      type: 'application/json',
    }),
  )
  a.download = currentProject + '-' + Date.now() + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
