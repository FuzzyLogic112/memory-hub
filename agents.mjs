export function identity(g) {
  const { agent_id, client, role, task_ids, project_id, expires } = g
  if (
    typeof agent_id !== 'string' ||
    !/^[a-z0-9_-]{1,80}$/.test(agent_id) ||
    typeof client !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,48}$/.test(client) ||
    typeof role !== 'string' ||
    !role.trim() ||
    role.length > 100 ||
    !Number.isSafeInteger(expires) ||
    g.permission !== 'read' ||
    (task_ids !== null &&
      (!Array.isArray(task_ids) ||
        !task_ids.length ||
        task_ids.some(
          (t) =>
            typeof t !== 'string' ||
            !t.startsWith(project_id + '-') ||
            !/^[A-Z0-9_-]+$/.test(t),
        )))
  )
    throw Error('Invalid agent')
  return {
    agent_id,
    provider: client,
    role,
    task_ids,
    project_id,
    expires,
    permission: 'read',
  }
}
