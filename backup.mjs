import { backup } from './storage.mjs'
export function mirror(env, vault, request = fetch) {
  const {
    HUB_BACKUP_REPO: repo,
    HUB_BACKUP_TOKEN: token,
    HUB_BACKUP_PASSWORD: password,
  } = env
  let synced = 0,
    running = false,
    when = null,
    result = '未启用'
  const enabled = Boolean(repo || token || password)
  if (
    enabled &&
    (!/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(repo || '') ||
      !token ||
      !password ||
      password.trim().length < 12)
  )
    throw Error('GitHub 备份配置不完整')
  async function sync(force = false) {
    if (
      !enabled ||
      running ||
      !vault.state ||
      (!force && synced === vault.version)
    )
      return false
    running = true
    const version = vault.version
    try {
      const root = 'https://api.github.com/repos/' + repo
      const send = (suffix, opts = {}) =>
        request(root + suffix, {
          ...opts,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'User-Agent': 'Memory-Hub-Backup',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
        })
      const info = await send('')
      if (!info.ok || (await info.json()).private !== true) throw Error()
      const path = '/contents/memory-hub.mhbak'
      const previous = await send(path)
      if (!previous.ok && previous.status !== 404) throw Error()
      const sha = previous.ok ? (await previous.json()).sha : undefined
      const content = (await backup(vault.state, password)).toString('base64')
      const saved = await send(path, {
        method: 'PUT',
        body: JSON.stringify({
          sha,
          message: 'Memory Hub encrypted backup',
          content,
        }),
      })
      if (!saved.ok) throw Error()
      synced = version
      when = Date.now()
      result = '已备份'
      return true
    } catch {
      result = '备份失败，请检查私有仓库与凭据'
      return false
    } finally {
      running = false
    }
  }
  return {
    sync,
    info: () => ({
      enabled,
      when,
      result: running
        ? '备份中'
        : enabled && result === '未启用'
          ? '等待同步'
          : result,
    }),
  }
}
