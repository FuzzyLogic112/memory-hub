import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { workspace } from './duo.mjs'
import { capabilityRegistry } from './capabilities.mjs'

function ensure(ok, msg = '参数或权限无效') {
  if (!ok) throw Error(msg)
}
const digest = (s) => createHash('sha256').update(s).digest('hex')
const text = (s, n = 100) => {
  ensure(
    typeof s === 'string' &&
      s.trim() &&
      s.length <= n &&
      !/(?:hoc_|amh_|adm_|hoa_|hor_|gh[pousr]_|github_pat_|bearer\s|-----BEGIN|[\x00-\x08\x0e-\x1f])/i.test(
        s,
      ),
    '请检查文字长度，勿提交密钥',
  )
  return s.trim()
}
export function management(vault, options = {}) {
  let state = vault.state,
    queue = Promise.resolve(),
    revision = 0
  const routing = capabilityRegistry()
  function write(fn, changesAuthorization = true) {
    const job = queue.then(async () => {
      const draft = structuredClone(state)
      const result = fn(draft)
      if (result === false) return false
      try {
        await vault.save(draft)
      } catch {
        throw Error('同步失败，请刷新核对后重试')
      }
      state = draft
      if (changesAuthorization) revision++
      return result
    })
    queue = job.catch(() => {})
    return job
  }
  function project(id, s = state) {
    const p = s.projects.find((p) => p.id === id)
    ensure(p, '项目不存在')
    return p
  }
  function member(id, s = state) {
    const a = s.agents.find((a) => !a.deleted && a.agent_id === id)
    ensure(a, '实例不存在')
    return a
  }
  const active = (a) => !a.deleted && !a.paused && a.expires > Date.now()
  function roster(id, s = state) {
    return s.agents
      .filter((a) => !a.deleted)
      .map(({ digest, oauthEpoch, ...a }) => {
        const mode = a.access[id]
        return {
          ...a,
          project_id: id,
          oauthEligible: !!options.oauth,
          enabled: !!mode,
          mode: mode || 'none',
          collaborate: mode === 'work' || mode === 'review',
          reporting: mode === 'work',
        }
      })
  }
  function dataset(id) {
    const p = project(id)
    const tasks = p.records
      .filter((e) => e.kind === 'task')
      .map((e) => ({
        task_id: e.task_id,
        head: e.id,
        title: e.title,
        owner: e.assignee || e.agent,
        status: 'active',
      }))
    return {
      revision:
        options.revision ||
        digest(
          JSON.stringify([p.id, p.title, p.summary, p.repo || '', p.records]),
        ).slice(0, 16),
      project: {
        slug: id.toLowerCase(),
        title: p.title,
        summary: p.summary,
        source_repo: p.repo || '',
      },
      status: {
        project_id: id,
        title: p.title,
        registered_phase: 'active',
        tasks,
        current_tasks: tasks.map((t) => t.task_id),
        needs_review: false,
      },
      handoffs: Object.fromEntries(
        tasks.map((t) => [
          t.task_id,
          p.records.find((r) => r.task_id === t.task_id && r.kind === 'handoff')
            ?.summary || '尚未发起交接',
        ]),
      ),
    }
  }
  function authenticate(header) {
    if (!/^Bearer amh_[a-f0-9]{64}$/.test(header || '')) return null
    const hash = digest(header.slice(7))
    const a = state.agents.find((x) => active(x) && x.digest === hash)
    if (!a) return null
    return grantFor(a)
  }

  // Consent always snapshots one grant. Never issue an OAuth token from a
  // legacy, potentially task-limited grant, or reuse the entire key ACL.
  function oauthChoices() {
    return state.agents
      .filter((a) => active(a) && !!a.digest)
      .flatMap((a) =>
        Object.entries(a.access).map(([id, mode]) => ({
          agent: a.agent_id,
          project: id,
          title: project(id).title,
          mode,
          epoch: a.oauthEpoch || 0,
        })),
      )
  }
  function oauthGrant({ agent, project: id, mode, epoch }) {
    const a = state.agents.find((a) => a.agent_id === agent)
    if (
      !a ||
      !active(a) ||
      !a.digest ||
      !['work', 'read', 'review'].includes(mode) ||
      a.access[id] !== mode ||
      (a.oauthEpoch || 0) !== epoch
    )
      return null
    return grantFor({ ...a, access: { [id]: mode } })
  }
  function grantFor(a) {
    const access = Object.entries(a.access)
    if (!access.length) return null
    const grants = access.map(([id, mode]) => {
      const work = mode === 'work',
        review = mode === 'review'
      return {
        agent_id: a.agent_id,
        role: a.role,
        client: a.provider,
        expires: a.expires,
        project_id: id,
        slug: dataset(id).project.slug,
        task_ids: null,
        permission: 'read',
        reporting: work || review,
        collaborate: work || review,
        routing: work,
        managed: true,
        mode,
      }
    })
    const first = grants[0]
    return {
      ...first,
      projects: grants,
      authVersion: revision,
      credentialEpoch: a.oauthEpoch || 0,
    }
  }
  function scope(id, version) {
    const data = dataset(id)
    const storage = {
      journal: async () => structuredClone(project(id).records),
      commit: (length, row) =>
        write((s) => {
          const p = project(id, s)
          ensure(
            version === undefined || version === revision,
            '成员权限已更新，请重试',
          )
          ensure(row.project_id === id)
          if (length !== p.records.length) return false
          p.records.unshift(row)
          return true
        }, false),
    }
    const db = {
      list: () => roster(id),
      credentialEpoch: (agent) => member(agent).oauthEpoch || 0,
    }
    const duo = workspace(
      storage,
      db,
      { ...data, status: { ...data.status, tasks: [], current_tasks: [] } },
      routing,
    )
    const source = async () => ({
      revision: data.revision,
      project: () => data.project,
      status: async () => {
        const { tasks } = await duo.view()
        return {
          ...data.status,
          tasks: tasks.map((t) => ({
            ...t,
            owner: t.assignee,
            status: t.state,
          })),
          current_tasks: tasks.filter((t) => !t.accepted).map((t) => t.task_id),
          needs_review: tasks.some((t) => t.state === 'review'),
        }
      },
      resume: (pid, task) => {
        ensure(pid === id && Object.hasOwn(data.handoffs, task))
        return data.handoffs[task]
      },
    })
    return { data, source, duo }
  }
  async function snapshot(id) {
    const { tasks, records, queue } = await scope(id).duo.view()
    const reports = records.filter((e) =>
      ['progress', 'handoff', 'accepted', 'cancel'].includes(e.kind),
    )
    return {
      workspace: { tasks, records, queue },
      reports,
      github: options.activity?.(id, project(id).repo) || [],
      system: options.system?.(),
      agents: roster(id),
      projects: state.projects.map(({ id, title }) => ({ id, title })),
      ...dataset(id),
    }
  }
  function grant(input, s) {
    ensure(input && typeof input === 'object' && !Array.isArray(input))
    const access = {}
    for (const [id, mode] of Object.entries(input)) {
      project(id, s)
      ensure(['work', 'read', 'review'].includes(mode))
      access[id] = mode
    }
    return access
  }
  async function mutate(id, x) {
    project(id)
    const { action } = x
    if (action === 'decision') return scope(id).duo.decide(x.target, x.decision)
    return write((s) => {
      const p = project(id, s)
      if (action === 'project') {
        const code = text(x.id, 24)
        ensure(
          /^[A-Z][A-Z0-9_]{1,23}$/.test(code) &&
            !s.projects.some((q) => q.id === code),
          '项目编号格式有误或已存在',
        )
        s.projects.push({
          id: code,
          title: text(x.title),
          summary: text(x.summary, 600),
          records: [],
        })
        return { id: code }
      }
      if (action === 'removeEmpty') {
        ensure(
          s.projects[0].id !== id &&
            !p.records.length &&
            !s.agents.some((a) => a.access?.[id]),
          '请先撤销项目授权，仅可删除空项目',
        )
        s.projects.splice(s.projects.indexOf(p), 1)
        return { ok: true }
      }
      if (action === 'editProject') {
        p.title = text(x.title)
        p.summary = x.summary ? text(x.summary, 600) : ''
        if (x.repo)
          ensure(
            /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(x.repo),
            '请填写 GitHub 仓库地址',
          )
        p.repo = x.repo || ''
        return { id }
      }
      if (
        ['add', 'edit', 'delete', 'toggle', 'rotate', 'revokeOAuth'].includes(
          action,
        )
      ) {
        const aid = text(x.agent_id, 48)
        ensure(
          /^[a-z][a-z0-9_-]*$/.test(aid) && aid !== 'admin',
          '实例 ID 仅限小写英文、数字、下划线和短横线',
        )
        if (action === 'add') {
          ensure(
            !s.agents.some((a) => a.agent_id === aid),
            '实例 ID 已使用，历史身份不能复用',
          )
          ensure(/^[A-Za-z0-9_-]{1,48}$/.test(text(x.provider)))
          s.agents.push({
            agent_id: aid,
            provider: x.provider.toUpperCase(),
            paused: false,
          })
        }
        const a = member(aid, s)
        // Do not resurrect old grants when permissions or pause state return.
        if (action !== 'add') a.oauthEpoch = (a.oauthEpoch || 0) + 1
        if (action === 'revokeOAuth') return { ok: true }
        if (action === 'delete') {
          s.agents[s.agents.indexOf(a)] = { agent_id: aid, deleted: true }
          return { ok: true }
        }
        if (action === 'toggle') {
          a.paused = !a.paused
          return { paused: a.paused }
        }
        if (action !== 'rotate') {
          a.access = grant(x.access, s)
          a.role = text(x.role)
          if (action === 'add')
            ensure(Object.keys(a.access).length, '至少选择一个授权项目')
        }
        if (action === 'add' || action === 'rotate') {
          const days = Number(x.days)
          ensure(Number.isInteger(days) && days >= 1 && days <= 365)
          const key = 'amh_' + randomBytes(32).toString('hex')
          a.digest = digest(key)
          a.expires = Date.now() + days * 86400000
          return { key }
        }
        return { ok: true }
      }
      const base = {
        project_id: id,
        id: randomUUID(),
        agent: 'admin',
        time: Date.now(),
      }
      function assignee(aid) {
        const a = member(aid, s)
        ensure(
          active(a) && a.access[id] === 'work',
          '请选择本项目有效的协作成员',
        )
        return aid
      }
      function schedule() {
        if (x.run_at == null || x.run_at === '') return 0
        ensure(
          Number.isSafeInteger(x.run_at) &&
            x.run_at > base.time &&
            x.run_at <= base.time + 366 * 86400000,
          '请选择未来一年内的时间',
        )
        return x.run_at
      }
      if (action === 'task') {
        ensure(
          new Set([
            ...p.records.filter((r) => r.kind === 'task').map((r) => r.task_id),
            ...dataset(id).status.current_tasks,
          ]).size < 200,
          '任务数量已达上限',
        )
        const task_id = id + '-D-' + base.id.slice(0, 13).toUpperCase()
        p.records.unshift({
          ...base,
          kind: 'task',
          task_id,
          head: base.id,
          title: text(x.title),
          summary: text(x.summary, 600),
          assignee: assignee(x.assignee),
          run_at: schedule(),
        })
        return { task_id }
      }
      const task_id = x.task_id
      const head =
        p.records.find((e) => e.kind === 'task' && e.task_id === task_id)?.id ||
        dataset(id).status.tasks.find(
          (t) =>
            t.task_id === task_id &&
            dataset(id).status.current_tasks.includes(task_id),
        )?.head
      ensure(head, '任务不存在')
      const rows = p.records.filter(
        (e) => e.task_id === task_id && e.head === head,
      )
      ensure(
        rows.find((e) => e.kind === 'decision' && e.target_kind === 'report')
          ?.action !== 'approve',
        '请先重新打开已验收任务',
      )
      const row = { ...base, task_id, head, kind: action }
      if (action === 'cancel') {
        ensure(
          rows.some((e) => e.id === x.target && e.kind === 'handoff') &&
            !rows.some((e) => e.handoff_id === x.target),
          '交接已处理',
        )
        row.handoff_id = x.target
      } else if (action === 'assign') {
        row.assignee = assignee(x.assignee)
        row.run_at = schedule()
      } else if (action === 'memory') row.summary = text(x.summary, 600)
      else if (action === 'handoff') {
        ensure(
          !(
            rows.find(
              (e) =>
                ['assign', 'task'].includes(e.kind) ||
                (e.kind === 'accepted' && e.assignee),
            )?.run_at > base.time
          ),
          '任务尚未到派发时间',
        )
        row.transfer = true
        row.recipient = assignee(x.recipient)
        row.summary = text(x.summary, 600)
      } else if (action === 'archive' || action === 'restore') {
        ensure(rows.some((e) => e.id === x.target && e.kind === 'memory'))
        row.target = x.target
      } else throw Error('无效操作')
      p.records.unshift(row)
      return { ok: true }
    })
  }
  return {
    authenticate,
    oauthChoices,
    oauthGrant,
    checkMember(projectId, agentId) {
      project(projectId)
      const a = member(agentId)
      return {
        agent: roster(projectId).find((x) => x.agent_id === agentId),
        epoch: a.oauthEpoch || 0,
      }
    },
    scope,
    snapshot,
    mutate,
    list: () => roster(state.projects[0].id),
    get home() {
      return state.projects[0].id
    },
    get projects() {
      return state.projects.map(({ id, repo }) => ({ id, repo }))
    },
    exportState: () => structuredClone(state),
    get version() {
      return revision
    },
  }
}
export async function body(req, limit = 32768) {
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json')
  let size = 0,
    parts = []
  for await (const c of req) {
    size += c.length
    ensure(size <= limit)
    parts.push(c)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}
