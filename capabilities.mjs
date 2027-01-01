const lifetime = 5 * 60 * 1000

export function capabilityIds(input) {
  if (typeof input !== 'string' || input.length > 600)
    throw Error('Invalid capabilities')
  const ids = input.split(',').map((id) => id.trim())
  if (
    ids.length > 20 ||
    ids.some((id) => !/^[a-z][a-z0-9-]{0,47}$/.test(id))
  )
    throw Error('Invalid capabilities')
  return [...new Set(ids)].sort()
}

export function workerEnvironment(input) {
  if (!['local', 'cloud'].includes(input)) throw Error('Invalid environment')
  return input
}

export function capabilityRegistry(now = Date.now) {
  const entries = new Map()
  function register(project, agent, epoch, environment, capabilities) {
    const profile = {
      agent_id: agent,
      environment,
      capabilities,
      expires_at: now() + lifetime,
    }
    entries.set(JSON.stringify([project, agent]), { project, epoch, profile })
    return profile
  }
  function list(project, workers) {
    const result = new Map()
    const time = now()
    for (const [key, entry] of entries) {
      if (entry.profile.expires_at <= time) {
        entries.delete(key)
      } else if (entry.project === project) {
        const agent = entry.profile.agent_id
        if (workers.get(agent) === entry.epoch) result.set(agent, entry)
        else entries.delete(key)
      }
    }
    return result
  }
  return { register, list }
}

export function matchesCapabilities(entry, capabilities, environment) {
  return (
    !!entry &&
    (!environment || entry.profile.environment === environment) &&
    capabilities.every((id) => entry.profile.capabilities.includes(id))
  )
}
