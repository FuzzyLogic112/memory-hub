let bootState = {},
  returnToConsent = false
async function accountRequest(action, body) {
  const r = await fetch('/auth/' + action, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Action': 'confirm' },
    body: JSON.stringify(body),
  })
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => null))?.error ||
        '操作未完成，请检查登录和网络',
    )
  return action === 'export' ? r.blob() : r.json()
}
const passwordField = (label, name, autofill = 'new-password') =>
  '<label>' +
  label +
  '<input name="' +
  name +
  '" required minlength="12" maxlength="256" type="password" autocomplete="' +
  autofill +
  '" placeholder="至少 12 个字符"></label>'
function bindAccount(f, fn) {
  f.onsubmit = async (e) => {
    e.preventDefault()
    const submit = f.querySelector('[type=submit]'),
      warn = f.querySelector('.warn')
    submit.disabled = true
    warn.textContent = ''
    try {
      await fn(Object.fromEntries(new FormData(f)))
    } catch (e) {
      warn.textContent = e.message
    } finally {
      submit.disabled = false
    }
  }
}
function renderLogin(message = '') {
  const first = bootState.ready === false
  root.innerHTML =
    '<section class="login start-screen">' +
    fog() +
    '<form id="entry">' +
    brand +
    '<h1>' +
    (first ? '创建管理员账户' : '登录工作台') +
    '</h1><p class="muted">' +
    (first
      ? '第 1 步，共 2 步 · 账户仅保存在此工作台。'
      : returnToConsent
        ? '登录后核对客户端、项目和授权范围。'
        : '使用这台服务器的管理员账户。') +
    '</p>' +
    (first && !bootState.code
      ? '<label>初始化码<input required name="code" type="password" autocomplete="off" placeholder="启动窗口或服务器环境变量中的初始化码"></label>'
      : '') +
    '<label>管理员账号<input required name="name" minlength="2" maxlength="40" autocomplete="username" placeholder="2–40 位中文、字母、数字或 . _ -"></label>' +
    passwordField(
      '密码',
      'password',
      first ? 'new-password' : 'current-password',
    ) +
    (first ? passwordField('确认密码', 'repeat') : '') +
    '<p class="warn" role="alert">' +
    esc(message) +
    '</p><button type="submit" class="primary">' +
    (first ? '下一步' : '登录') +
    icon('chevron-right') +
    '</button>' +
    (!first && bootState.github
      ? '<a class="github soft" href="/auth/github' +
        (returnToConsent ? '?consent=1' : '') +
        '">使用 GitHub 登录</a>'
      : '') +
    '<small>Memory Hub 5.0　·　' +
    (first ? '独立部署' : '闲置 15 分钟后自动退出') +
    '</small></form></section>'
  bindAccount($('#entry'), async (x) => {
    if (first) {
      if (x.password !== x.repeat) throw Error('两次输入的密码不一致')
      delete x.repeat
      projectSetup({ ...x, code: bootState.code || x.code })
    } else {
      await accountRequest('login', x)
      await enterHub()
    }
  })
}
function projectSetup(owner, restore = false) {
  const f = $('#entry')
  f.innerHTML =
    brand +
    '<h1>' +
    (restore ? '从加密备份恢复' : '创建首个项目') +
    '</h1><p class="muted">第 2 步，共 2 步 · ' +
    (restore
      ? '原有实例将暂停，请在导入后重新签发凭据。'
      : '每个项目独立管理记忆、权限和任务。') +
    '</p>' +
    (restore
      ? '<label>V5 加密备份<input name="file" type="file" accept=".mhbak" required></label>' +
        passwordField('备份密码', 'phrase', 'off')
      : '<label>项目名称<input name="title" placeholder="例如，产品研发" required maxlength="100"></label><label>项目编号<input name="id" value="HOME" pattern="[A-Z][A-Z0-9_]{1,23}" maxlength="24" required></label><small>以大写字母开头，可含数字和下划线。创建后固定。</small>') +
    '<div class="warn" role="alert"></div><button class="primary" type="submit">' +
    (restore ? '恢复并进入工作台' : '进入工作台') +
    icon('chevron-right') +
    '</button><div class="bar"><button type="button" class="link" id="previous">上一步</button><button type="button" class="link" id="restore">' +
    (restore ? '创建新项目' : '从备份恢复') +
    '</button></div>'
  $('#previous').onclick = () => renderLogin()
  $('#restore').onclick = () => projectSetup(owner, !restore)
  bindAccount(f, async (x) => {
    if (restore) {
      if (x.file.size > 13 * 1024 * 1024) throw Error('文件过大')
      x.file = await new Promise((resolve, reject) => {
        const io = new FileReader()
        io.onload = () => resolve(io.result.split(',')[1])
        io.onerror = () => reject(Error('无法读取文件'))
        io.readAsDataURL(x.file)
      })
      if (!x.file) throw Error('请选择有效的备份文件')
    }
    await accountRequest('setup', { ...owner, ...x })
    bootState.ready = true
    delete bootState.code
    await enterHub()
  })
}
async function enterHub() {
  if (returnToConsent) return location.replace('/oauth/consent')
  await refresh()
}
async function bootHub() {
  const query = new URLSearchParams(location.search)
  const code = new URLSearchParams(location.hash.slice(1)).get('setup')
  returnToConsent = query.get('consent') === '1'
  history.replaceState(null, '', '/')
  try {
    const r = await fetch('/auth/status', { cache: 'no-store' })
    bootState = await r.json()
    if (!bootState.ready) bootState.code = code
    if (bootState.loggedIn) return enterHub()
    renderLogin(query.has('login') ? '登录未完成，请重试。' : '')
  } catch {
    root.innerHTML =
      '<section class="login"><p>无法连接服务，请检查启动窗口并刷新页面。</p></section>'
  }
}
function settingsPage() {
  const s = data.system,
    b = s.backup
  return (
    '<section class="box prefs"><h2>部署与账户</h2>' +
    line('服务地址', location.origin) +
    line('数据存储', '本地 SQLite · 加密保存') +
    line('登录方式', s.github ? '本地账户 / GitHub' : '本地账户') +
    line('MCP 接入', s.oauth ? 'OAuth / Bearer' : '本地 Bearer') +
    btn('changePassword', '修改密码', 'key-round', 'soft') +
    '</section><section class="box prefs"><h2>迁移工作台</h2><p>加密备份包含所有项目、成员分工、任务与共享记忆，不含登录密码、实例密钥或 OAuth 连接。换机时在首次设置的第 2 步选择「从备份恢复」。</p>' +
    btn('downloadHub', '导出加密备份', 'layers', 'primary') +
    '</section><section class="box prefs"><h2>GitHub 私有备份</h2>' +
    line('同步状态', b.result) +
    (b.when ? line('最近一次', new Date(b.when).toLocaleString('zh-CN')) : '') +
    (b.enabled
      ? btn('syncBackup', '立即备份', 'refresh-cw', 'soft')
      : '<p>默认只保存在本机。若需要按分钟同步变化，请参考部署说明设置独立的私有备份仓库、访问凭据与备份密码。</p>') +
    '</section><section class="box prefs"><h2>GitHub 项目事件</h2>' +
    line('当前仓库', data.project.source_repo || '未绑定') +
    (s.webhook && s.oauth
      ? line('Webhook', location.origin + '/hooks/github/' + currentProject)
      : '<p>绑定仓库后，通过 HTTPS 地址与签名 Webhook 配置提交、PR 和 Actions 事件。</p>') +
    '</section>'
  )
}
function settingsClick(cmd) {
  if (cmd === 'syncBackup') {
    accountRequest('backup', {})
      .then(() => {
        note('已备份')
        return syncLive()
      })
      .catch((e) => note(e.message))
    return true
  }
  if (!['downloadHub', 'changePassword'].includes(cmd)) return false
  const exporting = cmd === 'downloadHub'
  show(
    exporting ? '导出加密备份' : '修改管理员密码',
    '<form id="prefs">' +
      (exporting
        ? '<p>请单独保存这个密码。遗失后无法恢复备份。</p>' +
          passwordField('设置备份密码', 'phrase', 'off')
        : passwordField('当前密码', 'password', 'current-password') +
          passwordField('新密码', 'next')) +
      passwordField('再次输入', 'repeat', exporting ? 'off' : 'new-password') +
      '<p class="warn"></p><button type="submit" class="primary">' +
      (exporting ? '加密并下载' : '保存新密码') +
      '</button></form>',
  )
  bindAccount($('#prefs'), async (x) => {
    if (x.repeat !== (exporting ? x.phrase : x.next))
      throw Error('两次输入的密码不一致')
    delete x.repeat
    const result = await accountRequest(exporting ? 'export' : 'password', x)
    if (exporting) {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(result)
      a.download =
        'MemoryHub-' + new Date().toISOString().slice(0, 10) + '.mhbak'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 15000)
    }
    close()
    note(exporting ? '加密备份已生成' : '已修改密码，其他管理会话已退出')
  })
  return true
}
