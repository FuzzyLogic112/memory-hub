import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createOAuth } from './oauth.mjs'
import { management } from './management.mjs'
import { listener } from './server.mjs'
import { panel } from './panel.mjs'
import { github } from './github.mjs'

const origin = 'https://hub.example',
  resource = origin + '/mcp'
const chat = 'https://chatgpt.com/connector_platform_oauth_redirect'
const google = 'https://oauth-redirect.googleusercontent.com/r/test-client'
const key = () => randomBytes(32).toString('base64url')
const cookies = (r) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
const location = (r) => r.headers.get('location')

async function fixture(t, fetchDocument) {
  const vault = {
    state: {
      projects: [{ id: 'SAMPLE', title: 'A & <B>', records: [] }],
      agents: [],
    },
    save: async () => {},
  }
  const manager = management(vault, { oauth: true })
  const edit = (action, x = {}) =>
    manager.mutate('SAMPLE', { agent_id: 'dot-test', action, ...x })
  await edit('project', { id: 'OTHER', title: 'Second', summary: 'other' })
  const member = {
    provider: 'DOTS',
    role: 'QA',
    days: 2,
    access: { SAMPLE: 'work', OTHER: 'read' },
  }
  const old = (await edit('add', member)).key
  const auth = github(
    {
      GITHUB_CLIENT_ID: 'login',
      GITHUB_CLIENT_SECRET: key(),
      HUB_OWNER_ID: '42',
      RENDER_EXTERNAL_HOSTNAME: 'hub.example',
    },
    async (url) =>
      Response.json(
        url.endsWith('/user') ? { id: 42 } : { access_token: key() },
      ),
  )
  const rows = new Map()
  const redis = {
    async set(k, v, ex, ttl, xx) {
      if (xx === 'XX' && !rows.has(k)) return null
      assert.equal(ex, 'EX')
      assert.ok(ttl > 0)
      rows.set(k, v)
    },
    async get(k) {
      return rows.get(k)
    },
    async call(cmd, k) {
      assert.equal(cmd, 'GETDEL')
      const v = rows.get(k)
      rows.delete(k)
      return v
    },
    async del(k) {
      rows.delete(k)
    },
  }
  const oauth = createOAuth({
    origin,
    manager,
    auth,
    redis,
    key: randomBytes(32),
    fetchDocument,
  })
  const admin = 'adm_' + randomBytes(32).toString('hex')
  const ui = panel(
    manager,
    {},
    createHash('sha256').update(admin).digest('hex'),
    auth,
    null,
    manager,
  )
  ui.connectOAuth(oauth)
  const server = listener(manager, undefined, ui.record, null, oauth)
  const [mcp] = server.listeners('request')
  server.removeListener('request', mcp)
  server.on('request', (req, res) =>
    req.url.startsWith('/admin/')
      ? ui.handle(req, res)
      : oauth.matches(req.url)
        ? oauth.handle(req, res)
        : req.url.startsWith('/auth/')
          ? auth.handle(req, res)
          : mcp(req, res),
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const send = (path, options = {}) =>
    fetch(url + path, { redirect: 'manual', ...options })
  const post = (path, data, headers = {}) =>
    send(path, { method: 'POST', headers, body: new URLSearchParams(data) })
  const register = (uri, method = 'none') =>
    send('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [uri],
        token_endpoint_auth_method: method,
        grant_types: ['authorization_code', 'refresh_token'],
      }),
    })
  const connect = async (token) => {
    const c = new Client({ name: 'probe', version: '1' })
    await c.connect(
      new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    )
    t.after(() => c.close())
    return async (name, args = {}) =>
      c.callTool({ name: 'hub_' + name, arguments: args })
  }
  return {
    manager,
    edit,
    member,
    old,
    register,
    send,
    post,
    connect,
    rows,
    oauth,
    url,
    admin,
  }
}

async function authorize(
  f,
  uri,
  method = 'none',
  choice = '0',
  decision = 'allow',
  options = {},
) {
  const { register, send, post } = f
  const registration = options.client ? null : await register(uri, method)
  if (registration) assert.equal(registration.status, 201)
  const client = options.client || (await registration.json())
  const verifier = key()
  const params = {
    client_id: client.client_id,
    redirect_uri: uri,
    response_type: 'code',
    state: key().repeat(48),
    scope: 'hub offline_access',
    resource,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }
  const start = (overrides) =>
    send('/authorize?' + new URLSearchParams({ ...params, ...overrides }))
  assert.equal(
    (await start({ redirect_uri: 'https://example.org' })).status,
    400,
  )
  const invalidRequest = await start({ resource: 'https://other.example/mcp' })
  if (options.generic) {
    assert.equal(invalidRequest.status, 400)
    assert.equal(location(invalidRequest), null)
  } else {
    const invalid = new URL(location(invalidRequest))
    assert.equal(invalid.searchParams.get('iss'), origin)
    assert.equal(invalid.searchParams.get('error'), 'invalid_target')
  }
  const pending = await start({})
  assert.equal(location(pending), '/oauth/consent')
  const browser = cookies(pending)
  const sign = await send(location(pending), { headers: { cookie: browser } })
  assert.equal(location(sign), '/auth/github?consent=1')
  const login = await send(location(sign))
  const callback = await send(
    '/auth/callback?code=mock&state=' +
      new URL(location(login)).searchParams.get('state'),
    { headers: { cookie: cookies(login) } },
  )
  assert.equal(location(callback), '/oauth/consent')
  const cookie = browser + '; ' + cookies(callback)
  const page = await send('/oauth/consent', { headers: { cookie } })
  assert.equal(page.headers.get('referrer-policy'), 'same-origin')
  const html = await page.text()
  assert.match(html, /A &#38; &#60;B&#62;/)
  assert.ok(!html.includes(f.old))
  const proof = html.match(/name="proof" value="([^"]+)"/)[1]
  const confirm = (headers) =>
    post(
      '/oauth/consent',
      {
        proof,
        decision,
        choice,
        days: options.days || 30,
        ...(options.verified ? { verified: 'yes' } : {}),
      },
      headers,
    )
  assert.equal((await confirm({ cookie: browser, origin })).status, 403)
  assert.equal(
    (await confirm({ cookie, origin: 'https://example.org' })).status,
    403,
  )
  const done = await confirm({ origin, cookie })
  if (options.generic) {
    assert.match(html, /name="verified"/)
    if (!options.verified) {
      assert.equal(done.status, 403)
      return
    }
  }
  assert.equal(done.status, 303)
  assert.equal((await confirm({ origin, cookie })).status, 400)
  const redirect = new URL(location(done))
  assert.equal(redirect.origin + redirect.pathname, uri)
  assert.equal(redirect.searchParams.get('iss'), origin)
  assert.equal(redirect.searchParams.get('state'), params.state)
  if (decision === 'deny') {
    assert.equal(redirect.searchParams.get('error'), 'access_denied')
    assert.equal(redirect.searchParams.has('code'), false)
    return
  }
  const code = redirect.searchParams.get('code')
  assert.ok(code)
  const paramsAuth =
    method === 'client_secret_basic'
      ? {}
      : {
          client_id: client.client_id,
          ...(client.client_secret
            ? { client_secret: client.client_secret }
            : {}),
        }
  const headers =
    method === 'client_secret_basic'
      ? {
          authorization:
            'Basic ' +
            Buffer.from(client.client_id + ':' + client.client_secret).toString(
              'base64',
            ),
        }
      : {}
  const exchange = (overrides) =>
    post(
      '/token',
      {
        ...paramsAuth,
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: uri,
        resource,
        ...overrides,
      },
      headers,
    )
  assert.equal((await exchange({ code_verifier: key() })).status, 400)
  const result = await exchange({})
  assert.equal(result.status, 200)
  const tokens = await result.json()
  assert.equal((await exchange({})).status, 400)
  const refresh = (token) =>
    post(
      '/token',
      {
        ...paramsAuth,
        grant_type: 'refresh_token',
        refresh_token: token,
        resource,
      },
      headers,
    )
  const revoke = (token) => post('/revoke', { ...paramsAuth, token }, headers)
  return { tokens, refresh, revoke }
}

test('OAuth discovery, callback restrictions, denial and client binding', async (t) => {
  const f = await fixture(t)
  const r = await f.send('/mcp', { method: 'POST' })
  assert.equal(r.status, 401)
  assert.ok(
    r.headers
      .get('www-authenticate')
      .includes(origin + '/.well-known/oauth-protected-resource/mcp'),
  )
  for (const suffix of ['', '/mcp']) {
    const prm = await (
      await f.send('/.well-known/oauth-protected-resource' + suffix)
    ).json()
    assert.equal(prm.resource, resource)
    const meta = await (
      await f.send('/.well-known/oauth-authorization-server' + suffix)
    ).json()
    assert.deepEqual(prm.authorization_servers, [meta.issuer])
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256'])
    assert.equal(meta.authorization_response_iss_parameter_supported, true)
  }
  for (const uri of [
    'https://example.org/',
    chat + '?next=other',
    'https://chatgpt.com.other.org/connector_platform_oauth_redirect',
    'https://oauth-redirect.googleusercontent.com/r/..',
  ]) {
    assert.equal((await f.register(uri)).status, 400)
  }
  await authorize(
    f,
    'https://chatgpt.com/connector/oauth/unit-test',
    'none',
    '0',
    'deny',
  )
})

test('ChatGPT public DCR, MCP writes confined to one project, refresh and revocation preserve old keys', async (t) => {
  const f = await fixture(t)
  const { tokens, refresh, revoke } = await authorize(f, chat)
  const call = await f.connect(tokens.access_token)
  const me = (await call('whoami')).structuredContent
  assert.equal(me.agent_id, 'dot-test')
  assert.deepEqual(me.access, [{ project_id: 'SAMPLE', mode: 'work' }])
  assert.deepEqual(
    (await call('list_projects')).structuredContent.projects.map(
      (p) => p.project_id,
    ),
    ['SAMPLE'],
  )
  assert.ok((await call('get_workspace', { project_id: 'OTHER' })).isError)
  assert.ok(
    (
      await call('create_task', {
        project_id: 'SAMPLE',
        title: 'Temporary test',
        summary: 'sandbox',
      })
    ).structuredContent,
  )
  for (const s of [tokens.access_token, tokens.refresh_token])
    assert.ok(
      (
        await call('create_task', {
          project_id: 'SAMPLE',
          title: 'Do not log',
          summary: s,
        })
      ).isError,
    )
  for (const s of [tokens.access_token, tokens.refresh_token, f.old])
    assert.ok(!JSON.stringify([...f.rows]).includes(s))
  const next = await refresh(tokens.refresh_token)
  assert.equal(next.status, 200)
  const rotated = await next.json()
  assert.notEqual(rotated.refresh_token, tokens.refresh_token)
  assert.ok(
    (await (await f.connect(rotated.access_token))('whoami')).structuredContent,
  )
  assert.equal((await revoke(rotated.refresh_token)).status, 200)
  assert.equal(
    (
      await f.send('/mcp', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens.access_token },
      })
    ).status,
    401,
  )
  assert.equal((await refresh(rotated.refresh_token)).status, 400)
  const original = await f.connect(f.old)
  assert.equal(
    (await original('list_projects')).structuredContent.projects.length,
    2,
  )
})

for (const method of ['client_secret_post', 'client_secret_basic']) {
  test(
    'Gemini ' + method + ' read-only project and immediate owner revocation',
    async (t) => {
      const f = await fixture(t)
      const { tokens, refresh } = await authorize(f, google, method, '1')
      const call = await f.connect(tokens.access_token)
      assert.equal((await call('whoami')).structuredContent.project_id, 'OTHER')
      assert.ok((await call('get_context', { project_id: 'SAMPLE' })).isError)
      assert.ok(
        (await call('get_workspace', { project_id: 'OTHER' }))
          .structuredContent,
      )
      assert.ok(
        (
          await call('create_task', {
            project_id: 'OTHER',
            title: 'never',
            summary: 'no',
          })
        ).isError,
      )
      if (method === 'client_secret_post') await f.edit('revokeOAuth')
      else {
        await f.edit('toggle')
        await f.edit('toggle')
      }
      assert.equal((await refresh(tokens.refresh_token)).status, 400)
      assert.equal(
        (
          await f.send('/mcp', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + tokens.access_token },
          })
        ).status,
        401,
      )
      assert.ok(f.manager.authenticate('Bearer ' + f.old))
    },
  )
}

test('refresh replay revokes the family and permission changes invalidate previous consent', async (t) => {
  const f = await fixture(t)
  const { tokens, refresh } = await authorize(f, chat)
  const next = await (await refresh(tokens.refresh_token)).json()
  assert.equal((await refresh(tokens.refresh_token)).status, 400)
  assert.equal((await refresh(next.refresh_token)).status, 400)
  const another = await authorize(f, google)
  await f.edit('edit', { ...f.member, access: { SAMPLE: 'read' } })
  await f.edit('edit', f.member)
  assert.equal(
    (await another.refresh(another.tokens.refresh_token)).status,
    400,
  )
  assert.equal(
    (
      await f.send('/mcp', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + another.tokens.access_token },
      })
    ).status,
    401,
  )
  assert.ok(f.manager.authenticate('Bearer ' + f.old))
})

const generic = 'https://agent.example/oauth/return'
const registerGeneric = (f, options = {}) =>
  authorize(f, generic, 'none', '0', 'allow', {
    generic: true,
    verified: true,
    days: 1,
    ...options,
  })

test('V4 registration grants nothing until explicit callback confirmation', async (t) => {
  const f = await fixture(t)
  const { callback, clientDocument, publicIP } = await import('./clients.mjs')
  assert.equal(callback('http://127.0.0.1:3948/callback').hostname, '127.0.0.1')
  assert.equal((await f.register('http://[::1]:3948/callback')).status, 201)
  for (const uri of [
    'https://127.0.0.1/cb',
    'http://example.org/cb',
    'http://localhost/cb',
    'https://x.example/cb#foo',
    'https://x.example/a/../b',
    'https://*.example/path',
    'https://user@x.example/cb',
    'https://x.example/cb?next=1',
  ])
    assert.throws(() => callback(uri))
  for (const ip of [
    '::1',
    '::ffff:127.0.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    'fc00::1',
    '100.64.0.1',
  ])
    assert.equal(publicIP(ip), false)
  assert.equal(publicIP('8.8.8.8'), true)
  await assert.rejects(
    clientDocument(generic, async () => ({
      client_id: chat,
      client_name: 'chat',
      redirect_uris: [chat],
    })),
  )
  await registerGeneric(f, { verified: false })
  const pending = await f.oauth.snapshot('SAMPLE', { headers: {} })
  assert.equal(pending.links.length, 0)
  assert.equal(pending.requests.length, 1)
  await f.oauth.change('SAMPLE', {
    action: 'oauthReject',
    id: pending.requests[0].id,
  })
  assert.equal(
    (await f.oauth.snapshot('SAMPLE', { headers: {} })).requests.length,
    0,
  )
})

test('V4 manual registration and CIMD perform real PKCE exchanges, scoped diagnostics', async (t) => {
  const docId = 'https://agent.example/client.json'
  const f = await fixture(t, async (url) => {
    assert.equal(url.href, docId)
    return { client_id: docId, client_name: 'Agent', redirect_uris: [generic] }
  })
  const client = await f.oauth.change('SAMPLE', {
    action: 'oauthRegister',
    uri: generic,
  })
  const a = await registerGeneric(f, { client })
  const b = await registerGeneric(f, { client: { client_id: docId } })
  for (const { tokens } of [a, b]) {
    const call = await f.connect(tokens.access_token)
    assert.deepEqual((await call('whoami')).structuredContent.access, [
      { project_id: 'SAMPLE', mode: 'work' },
    ])
    assert.ok((await call('get_workspace', { project_id: 'OTHER' })).isError)
  }
  const d = await f.oauth.snapshot('SAMPLE', { headers: {} })
  assert.equal(d.links.length, 2)
  assert.deepEqual(d.links.map((l) => l.type).sort(), ['CIMD', '手动注册'])
  assert.ok(d.links.every((l) => l.until <= Date.now() + 86400000 && l.last))
  assert.ok(d.diagnostics.some((e) => e.action === '令牌交换'))
  assert.doesNotMatch(
    JSON.stringify(d),
    /hoc_|hoa_|hor_|family|client_secret|code_verifier/,
  )
  assert.equal(
    (await f.oauth.snapshot('OTHER', { headers: {} })).links.length,
    0,
  )
})

test('V4 pause is reversible, revoke is final and independent per connection', async (t) => {
  const f = await fixture(t)
  const a = await registerGeneric(f)
  const b = await authorize(f, chat)
  const grant = (x) => f.oauth.authenticate('Bearer ' + x.tokens.access_token)
  const { id } = (await f.oauth.snapshot('SAMPLE', { headers: {} })).links.find(
    (l) => l.origin === 'https://agent.example',
  )
  const change = (action, p = 'SAMPLE') => f.oauth.change(p, { action, id })
  await assert.rejects(change('oauthPause', 'OTHER'))
  await change('oauthPause')
  assert.equal(await grant(a), null)
  assert.ok(await grant(b))
  assert.equal((await a.refresh(a.tokens.refresh_token)).status, 400)
  await change('oauthResume')
  assert.ok(await grant(a))
  const next = await a.refresh(a.tokens.refresh_token)
  assert.equal(next.status, 200)
  await change('oauthDisconnect')
  await assert.rejects(change('oauthResume'))
  assert.equal(await grant(a), null)
  assert.equal(await grant({ tokens: await next.json() }), null)
  assert.ok(await grant(b))
  assert.ok(f.manager.authenticate('Bearer ' + f.old))
})

test('V4 REST and stdio use the existing tool ACL, no admin or OAuth fallback', async (t) => {
  const f = await fixture(t)
  const api = (name, args, token = f.old) =>
    f.send('/api/v1/tools/hub_' + name, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(args),
    })
  assert.equal((await (await api('whoami', {})).json()).agent_id, 'dot-test')
  assert.equal(
    (await api('get_workspace', { project_id: 'OTHER' })).status,
    200,
  )
  assert.equal(
    (await api('get_workspace', { project_id: 'NEVER' })).status,
    403,
  )
  assert.equal(
    (
      await api('create_task', {
        project_id: 'OTHER',
        title: 'test',
        summary: 's',
      })
    ).status,
    403,
  )
  assert.equal(
    (await api('whoami', {}, (await authorize(f, chat)).tokens.access_token))
      .status,
    401,
  )
  assert.equal((await api('whoami', [])).status, 400)
  assert.equal((await api('whoami', { bad: 'x'.repeat(33000) })).status, 400)
  const { bridge } = await import('./stdio.mjs')
  const { InMemoryTransport } = await import(
    '@modelcontextprotocol/sdk/inMemory.js'
  )
  const [local, server] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'local', version: '1' })
  await bridge(f.old, server, (url, init) => {
    assert.equal(init.redirect, 'error')
    return fetch(f.url + '/mcp', init)
  })
  await client.connect(local)
  t.after(() => client.close())
  assert.ok(
    (await client.listTools()).tools.some((x) => x.name === 'hub_whoami'),
  )
  assert.equal(
    (await client.callTool({ name: 'hub_whoami', arguments: {} }))
      .structuredContent.agent_id,
    'dot-test',
  )
})

test('Panel verifies real OAuth tool calls per active session and project without project writes', async (t) => {
  const f = await fixture(t)
  const path = '/admin/check/dot-test'
  const check = async (suffix = '', project = 'SAMPLE') => {
    const r = await f.send(path + suffix, {
      headers: { Authorization: 'Bearer ' + f.admin, 'X-Hub-Project': project },
    })
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    return r.json()
  }
  const a = await registerGeneric(f)
  const b = await authorize(f, chat)
  const { links } = await f.oauth.snapshot('SAMPLE', { headers: {} })
  const link = links.find((l) => l.origin === 'https://agent.example')
  const first = await f.connect(a.tokens.access_token)
  const second = await f.connect(b.tokens.access_token)
  assert.equal((await f.send(path)).status, 401)
  assert.equal(
    (
      await f.send(path, {
        headers: { Authorization: 'Bearer ' + a.tokens.access_token },
      })
    ).status,
    401,
  )
  const empty = await check()
  assert.equal(empty.state, 'waiting')
  assert.equal(empty.oauth.active, 2)
  const since = '?since=' + empty.marker
  const args = { project_id: 'SAMPLE' }
  await first('whoami')
  await first('list_projects')
  for (const tool of ['get_context', 'list_tasks', 'get_workspace'])
    await second(tool, args)
  assert.equal((await check(since)).state, 'partial')
  assert.equal(
    (await check('/' + link.id + since)).steps.filter((e) => e.ok).length,
    2,
  )
  assert.equal((await check(since, 'OTHER')).state, 'waiting')
  await first('get_context', args)
  await first('list_tasks', args)
  await first('get_workspace', { ...args, cursor: 'bad' })
  assert.equal((await check('/' + link.id + since)).state, 'rejected')
  await first('get_workspace', args)
  const passed = await check('/' + link.id + since)
  assert.equal(passed.state, 'passed')
  assert.equal(passed.channel, 'MCP · OAuth')
  assert.equal(passed.origin, link.origin)
  assert.ok(passed.connectionExpires)
  assert.doesNotMatch(
    JSON.stringify(passed),
    /amh_|adm_|hoa_|hor_|OTHER|client_secret|A & <B>/,
  )
  assert.equal((await check('?since=' + passed.marker)).state, 'waiting')
  await f.oauth.change('SAMPLE', { action: 'oauthPause', id: link.id })
  assert.equal((await check('/' + link.id)).state, 'disconnected')
  assert.notEqual((await check()).state, 'passed')
  await f.oauth.change('SAMPLE', { action: 'oauthDisconnect', id: link.id })
  assert.equal((await check('/' + link.id)).state, 'disconnected')
  assert.equal((await f.manager.snapshot('SAMPLE')).workspace.records.length, 0)
})

test('Panel separates MCP from REST, validates multi-project bearer scope and clears retired evidence', async (t) => {
  const f = await fixture(t)
  const client = await f.connect(f.old)
  const check = async (project = 'SAMPLE') =>
    (
      await f.send('/admin/check/dot-test', {
        headers: {
          Authorization: 'Bearer ' + f.admin,
          'X-Hub-Project': project,
        },
      })
    ).json()
  await client('whoami')
  await client('list_projects')
  const args = { project_id: 'OTHER' }
  for (const tool of ['get_context', 'list_tasks']) await client(tool, args)
  const r = await f.send('/api/v1/tools/hub_get_workspace', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + f.old,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  })
  assert.equal(r.status, 200)
  assert.equal((await check('OTHER')).state, 'partial')
  await client('get_workspace', args)
  assert.equal((await check('OTHER')).state, 'passed')
  assert.equal((await check()).state, 'partial')
  await f.edit('rotate', { days: 7 })
  assert.equal((await check('OTHER')).state, 'waiting')
  await f.edit('toggle')
  assert.equal((await check()).state, 'paused')
})
