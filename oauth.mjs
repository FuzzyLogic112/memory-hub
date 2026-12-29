import { callback, clientDocument } from './clients.mjs'
import { connections, connectionId } from './connections.mjs'
import express from 'express'
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import { EncryptJWT, jwtDecrypt } from 'jose'
import {
  mcpAuthRouter,
  createOAuthMetadata,
} from '@modelcontextprotocol/sdk/server/auth/router.js'
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'

const random = () => randomBytes(32).toString('base64url')
const scopeNames = ['hub', 'offline_access']
const methods = ['none', 'client_secret_post', 'client_secret_basic']
const browserKey = '__Host-hub_oauth'
const esc = (x) =>
  String(x).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const modes = {
  read: '只读',
  review: '审核员 · 可提交验收报告',
  work: '协作读写 · 可写入记忆、进度与交接',
}
const clientKind = (uri) => {
  if (
    /^https:\/\/chatgpt\.com\/(connector_platform_oauth_redirect|connector\/oauth\/[a-zA-Z0-9_-]{1,256})$/.test(
      uri,
    )
  )
    return 'ChatGPT / Dots'
  if (
    /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[a-zA-Z0-9._~-]{1,256}$/.test(
      uri,
    ) &&
    new URL(uri).href === uri
  )
    return 'Google / Gemini'
  return null
}

// Redis only receives hashed references and encrypted, purpose-bound payloads.
// An expired or evicted entry requires a fresh grant, never a fallback key.
function tickets(redis, key, origin) {
  const secret = new Uint8Array(
    hkdfSync('sha256', key, Buffer.from(origin), 'Memory Hub OAuth v5.0', 32),
  )
  const index = (kind, id) =>
    'hub:v50:' + kind + ':' + createHash('sha256').update(id).digest('hex')
  return {
    async put(kind, id, value, ttl, existing = false) {
      const sub = index(kind, id)
      const blob = await new EncryptJWT({ value })
        .setSubject(sub)
        .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .encrypt(secret)
      const saved = await redis.set(
        sub,
        blob,
        'EX',
        ttl,
        ...(existing ? ['XX'] : []),
      )
      if (existing && saved === null) throw Error('连接已失效')
    },
    async get(kind, id, consume = false) {
      if (typeof id !== 'string' || !id || id.length > 1024) return
      const sub = index(kind, id)
      const blob = consume
        ? await redis.call('GETDEL', sub)
        : await redis.get(sub)
      if (!blob) return
      const { payload } = await jwtDecrypt(blob, secret, {
        subject: sub,
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
      })
      return payload.value
    },
    remove: (kind, id) => redis.del(index(kind, id)),
  }
}

export function createOAuth({
  origin,
  auth,
  manager,
  redis,
  key,
  audit,
  fetchDocument,
}) {
  if (
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://') ||
    key.length !== 32
  )
    throw Error('Invalid OAuth configuration')
  const resource = origin + '/mcp'
  const store = tickets(redis, key, origin)
  const directory = connections(store, manager, audit)
  const browserId = (req) =>
    req.headers.cookie
      ?.split(/; */)
      .find((v) => v.startsWith(browserKey + '='))
      ?.slice(browserKey.length + 1)
  function checkResource(url) {
    if (url && url.href !== resource)
      throw new InvalidTargetError('Unexpected resource')
  }
  function checkScopes(scopes) {
    if (scopes.some((s) => !scopeNames.includes(s)) || !scopes.includes('hub'))
      throw new InvalidScopeError('Expected hub')
  }
  function checkGrant(entry, client) {
    if (
      !entry ||
      entry.client !== client.client_id ||
      !manager.oauthGrant(entry.binding)
    )
      throw new InvalidGrantError('Grant expired or revoked')
    return entry
  }
  async function issue(session) {
    const grant = manager.oauthGrant(session.binding)
    const remaining = Math.floor(
      (Math.min(session.until, grant?.expires || 0) - Date.now()) / 1000,
    )
    if (remaining <= 0) throw new InvalidGrantError('Grant expired')
    const access_token = 'hoa_' + random(),
      refresh_token = 'hor_' + random()
    const expires_in = Math.min(3600, remaining)
    if (session.since === undefined) session.since = Date.now()
    await directory.remember(session)
    await store.put('access', access_token, session, expires_in)
    await store.put('refresh', refresh_token, session, remaining)
    return {
      access_token,
      token_type: 'Bearer',
      expires_in,
      refresh_token,
      scope: session.scopes.join(' '),
    }
  }
  async function active(entry) {
    return (
      entry &&
      entry.until > Date.now() &&
      (await store.get('family', entry.family)) === true
    )
  }
  const provider = {
    clientsStore: {
      async registerClient(c) {
        const uris = c.redirect_uris
        try {
          for (const uri of uris) callback(uri)
        } catch {
          throw new InvalidClientMetadataError(
            'Use a canonical HTTPS callback with a path or an explicit loopback port. No query or fragment.',
          )
        }
        const method = c.token_endpoint_auth_method || 'client_secret_post'
        if (
          !uris.length ||
          uris.length > 8 ||
          !methods.includes(method) ||
          c.grant_types?.some(
            (g) => !['authorization_code', 'refresh_token'].includes(g),
          ) ||
          c.response_types?.some((r) => r !== 'code')
        )
          throw new InvalidClientMetadataError(
            'Use an authorization code client with 1-8 valid callbacks',
          )
        const client = {
          client_id: c.client_id,
          client_id_issued_at: c.client_id_issued_at,
          redirect_uris: uris,
          token_endpoint_auth_method: method,
          client_secret: c.client_secret,
          client_secret_expires_at: c.client_secret_expires_at,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }
        await store.put('client', client.client_id, client, 86400)
        return client
      },
      async getClient(id) {
        if (typeof id !== 'string') return
        const cached = await store.get('client', id)
        if (cached || !id.startsWith('https://')) return cached
        try {
          const doc = await clientDocument(id, fetchDocument)
          await store.put('client', id, doc, 300)
          return doc
        } catch {
          directory.log('CIMD', '客户端元数据获取或校验失败')
          return undefined
        }
      },
    },
    async authorize(client, params, res) {
      const { redirectUri, codeChallenge, state } = params
      if (
        !client.redirect_uris.includes(redirectUri) ||
        !callback(redirectUri) ||
        !/^[\w-]{43}$/.test(codeChallenge) ||
        !state ||
        state.length > 12288
      )
        throw new InvalidGrantError('Invalid redirect, state or PKCE')
      checkResource(params.resource)
      const scopes = params.scopes.length ? params.scopes : ['hub']
      checkScopes(scopes)
      const browser = random()
      const expires = Date.now() + 600000
      const clientType = client.manual
        ? '手动注册'
        : client.client_id.startsWith('https://')
          ? 'CIMD'
          : 'DCR'
      await store.put(
        'pending',
        browser,
        {
          client: client.client_id,
          redirectUri,
          state,
          codeChallenge,
          scopes,
          clientType,
          expires,
        },
        600,
      )
      res.cookie(browserKey, browser, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 600000,
      })
      res.redirect(303, '/oauth/consent')
    },
    async challengeForAuthorizationCode(client, code) {
      return checkGrant(await store.get('code', code), client).codeChallenge
    },
    async exchangeAuthorizationCode(
      client,
      code,
      _verifier,
      redirect,
      requested,
    ) {
      checkResource(requested)
      const entry = checkGrant(await store.get('code', code, true), client)
      if (redirect !== entry.redirectUri)
        throw new InvalidGrantError('Redirect mismatch')
      const family = random()
      const session = {
        family,
        client: entry.client,
        binding: entry.binding,
        origin: callback(entry.redirectUri).origin,
        type: entry.clientType,
        scopes: entry.scopes,
        until: Date.now() + (entry.days || 30) * 86400000,
      }
      if (!client.client_id.startsWith('https://'))
        await store.put('client', client.client_id, client, 365 * 86400)
      await store.put('family', family, true, (entry.days || 30) * 86400)
      return issue(session)
    },
    async exchangeRefreshToken(client, token, scopes, requested) {
      checkResource(requested)
      const ticket = await store.get('refresh', token)
      if (!ticket) {
        const spent = await store.get('spent', token)
        if (spent?.client === client.client_id)
          await store.remove('family', spent.family)
      }
      const previous = checkGrant(ticket, client)
      if (scopes) {
        checkScopes(scopes)
        if (scopes.some((s) => !previous.scopes.includes(s)))
          throw new InvalidScopeError('Scope not granted')
      }
      if (!(await active(previous)))
        throw new InvalidGrantError('Inactive session')
      const current = await store.get('refresh', token, true)
      if (!current) {
        await store.remove('family', previous.family)
        throw new InvalidGrantError('Token already used')
      }
      // Keep a non-redeemable marker to revoke the family on refresh replay.
      await store.put(
        'spent',
        token,
        { client: current.client, family: current.family },
        Math.max(1, Math.ceil((current.until - Date.now()) / 1000)),
      )
      return issue({ ...current, scopes: scopes || current.scopes })
    },
    async revokeToken(client, { token }) {
      const entry = await store.get(
        token.startsWith('hor_') ? 'refresh' : 'access',
        token,
      )
      if (entry?.client === client.client_id)
        await store.remove('family', entry.family)
    },
  }
  const app = express()
  app.disable('x-powered-by')
  app.enable('case sensitive routing')
  // Render terminates TLS; forwarded addresses must not become trusted input.
  // Use shared, bounded endpoint budgets on this single-owner service.
  const rateLimit = {
    validate: { xForwardedForHeader: false, forwardedHeader: false },
  }
  const options = {
    provider,
    issuerUrl: new URL(origin),
    resourceServerUrl: new URL(resource),
    scopesSupported: scopeNames,
    resourceName: 'Memory Hub',
    clientRegistrationOptions: { clientSecretExpirySeconds: 0, rateLimit },
    authorizationOptions: { rateLimit },
    tokenOptions: { rateLimit },
    revocationOptions: { rateLimit },
  }
  const metadata = {
    ...createOAuthMetadata(options),
    issuer: origin,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: methods,
    revocation_endpoint_auth_methods_supported: methods,
  }
  const prm = '/.well-known/oauth-protected-resource'
  const asm = '/.well-known/oauth-authorization-server'
  const endpoints = new Set([
    prm,
    prm + '/mcp',
    asm,
    asm + '/mcp',
    '/register',
    '/authorize',
    '/token',
    '/revoke',
    '/oauth/consent',
  ])
  app.use((req, res, next) => {
    const endpoint = req.originalUrl.split('?')[0]
    res.on('finish', () => {
      const stage = {
        '/register': '客户端注册',
        '/authorize': '发起授权',
        '/token': '令牌交换',
        '/oauth/consent': '所有者确认',
        '/revoke': '撤销授权',
      }[endpoint]
      if (!stage) return
      const status = res.statusCode
      const hint =
        status === 429
          ? '请求频率过高'
          : status === 403
            ? '登录、来源或申请校验失败'
            : status >= 400
              ? {
                  '/register': '检查回调地址与认证方式',
                  '/authorize': '检查客户端、回调、scope 与 PKCE',
                  '/token': '检查授权码、有效期与客户端认证',
                }[endpoint] || '申请无效或过期'
              : '请求完成'
      directory.log(stage, status + ' · ' + hint)
    })
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    })
    if (
      req.headers.origin &&
      req.headers.origin !== origin &&
      req.method === 'POST'
    )
      return res.sendStatus(403)
    next()
  })
  app.get([prm, prm + '/mcp'], (_req, res) =>
    res.set('Access-Control-Allow-Origin', '*').json({
      resource,
      authorization_servers: [origin],
      scopes_supported: scopeNames,
      bearer_methods_supported: ['header'],
      resource_name: 'Memory Hub',
    }),
  )
  app.get([asm, asm + '/mcp'], (_req, res) =>
    res.set('Access-Control-Allow-Origin', '*').json(metadata),
  )
  // Include the exact advertised issuer on SDK error redirects as well.
  app.use('/authorize', (req, res, next) => {
    const redirect = res.redirect.bind(res)
    res.redirect = (status, target) => {
      if (clientKind(target.split('?')[0])) {
        const url = new URL(target)
        url.searchParams.set('iss', origin)
        target = url.href
      } else if (target !== '/oauth/consent') {
        // Never turn an untrusted failed authorization into an open redirect.
        return res.status(400).json({ error: 'invalid_request' })
      }
      return redirect(status, target)
    }
    next()
  })

  const form = express.urlencoded({
    extended: false,
    inflate: false,
    limit: '32kb',
  })
  app.post(['/token', '/revoke'], form, (req, res, next) => {
    const header = req.headers.authorization
    if (!req.body || !req.is('application/x-www-form-urlencoded'))
      return res.sendStatus(400)
    if (header) {
      if (
        !/^Basic [\w+/]+=*$/i.test(header) ||
        req.body.client_secret !== undefined
      )
        return res.sendStatus(401)
      const [id, secret, ...extra] = Buffer.from(header.slice(6), 'base64')
        .toString()
        .split(':')
      if (
        !id ||
        !secret ||
        extra.length ||
        (req.body.client_id && req.body.client_id !== id)
      )
        return res.sendStatus(401)
      req.body.client_id = id
      req.body.client_secret = secret
    }
    if (
      req.body.grant_type === 'authorization_code' &&
      !/^[A-Za-z0-9_.~-]{43,128}$/.test(req.body.code_verifier || '')
    )
      return res.status(400).json({ error: 'invalid_grant' })
    next()
  })
  app.use(mcpAuthRouter(options))
  app.all('/oauth/consent', form, async (req, res) => {
    const browser = browserId(req)
    const flow = await store.get('pending', browser)
    if (!flow)
      return res
        .status(400)
        .type('text')
        .send('授权请求无效或已过期，请从客户端重新连接。')
    if (req.method === 'GET') {
      if (!auth.valid(req))
        return res.redirect(303, auth.loginPath || '/auth/github?consent=1')
      // Snapshot only the displayed choices. Recheck the epoch and mode on approval.
      directory.pending(browser, flow)
      const choices = manager.oauthChoices()
      const proof = random()
      await store.put('consent', proof, { browser, choices }, 600)
      return res
        .type('html')
        .send(
          consentPage(
            flow.redirectUri,
            proof,
            choices,
            flow.clientType,
            flow.client,
          ),
        )
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      !auth.valid(req)
    )
      return res.sendStatus(403)
    const approval = await store.get('consent', req.body?.proof, true)
    if (!approval || approval.browser !== browser) return res.sendStatus(403)
    const { decision, choice } = req.body
    if (
      decision === 'allow' &&
      !clientKind(flow.redirectUri) &&
      req.body.verified !== 'yes'
    )
      return res.sendStatus(403)
    const days = Number(req.body.days ?? 30)
    if (decision === 'allow' && ![1, 7, 30].includes(days))
      return res.sendStatus(400)
    const chosen =
      typeof choice === 'string' &&
      /^\d+$/.test(choice) &&
      approval.choices[choice]
    if (
      decision !== 'deny' &&
      (decision !== 'allow' || !chosen || !manager.oauthGrant(chosen))
    )
      return res.sendStatus(403)
    if (!(await store.get('pending', browser, true))) return res.sendStatus(400)
    directory.clear(browser)
    res.clearCookie(browserKey, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    })
    const url = new URL(flow.redirectUri)
    url.searchParams.set('state', flow.state)
    url.searchParams.set('iss', origin)
    if (decision === 'deny') {
      directory.log('接入申请', '已拒绝')
      if (!clientKind(flow.redirectUri))
        return res.type('text').send('已拒绝授权，未向客户端提供项目数据。')
      url.searchParams.set('error', 'access_denied')
    } else {
      const code = random()
      const { agent, project, mode, epoch } = chosen
      await store.put(
        'code',
        code,
        {
          client: flow.client,
          clientType: flow.clientType,
          days,
          redirectUri: flow.redirectUri,
          codeChallenge: flow.codeChallenge,
          scopes: flow.scopes,
          binding: { agent, project, mode, epoch },
        },
        90,
      )
      audit?.(agent, 'OAuth 授权 ' + project, '成功', project)
      url.searchParams.set('code', code)
    }
    return res.redirect(303, url.href)
  })
  app.use((_err, _req, res, _next) =>
    res.status(400).json({ error: 'invalid_request' }),
  )
  return {
    matches: (path) => endpoints.has(path.split('?')[0]),
    handle: app,
    snapshot: (project, req) => directory.snapshot(project, browserId(req)),
    change: directory.change,
    challenge:
      'Bearer resource_metadata="' + origin + prm + '/mcp", scope="hub"',
    async authenticate(header) {
      if (!/^Bearer hoa_[\w-]{43}$/i.test(header || '')) return null
      const entry = await store.get('access', header.slice(7))
      if (!(await active(entry))) return null
      const grant = manager.oauthGrant(entry.binding)
      if (grant) await directory.remember(entry, true).catch(() => {})
      return grant
        ? { ...grant, oauth: true, linkId: connectionId(entry.family) }
        : null
    },
  }
}

export function consentPage(
  uri,
  proof,
  choices,
  clientType = 'OAuth',
  clientId = '',
) {
  const rows = choices
    .map(
      (x, i) => `<label class="grant-choice">
    <input type="radio" name="choice" required value="${i}">
    <span><b>${esc(x.agent)}</b> · ${esc(modes[x.mode])}<br>${esc(x.title)} · ${esc(x.project)}</span>
  </label>`,
    )
    .join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>授权连接 · Memory Hub</title><link rel="stylesheet" href="/style.css"></head>
    <body><main class="oauth-consent"><section class="box">
    <b>Memory Hub · V5.0 · ${esc(clientType)}</b>
    <h1>授权 ${esc(clientKind(uri) || callback(uri).host)} 访问一个项目</h1>
    <p>仅在你刚刚从目标客户端发起连接时继续。请核对回调地址，若请求来源不明，请拒绝。</p>
    <code>${esc(uri)}</code>
    <form method="post" action="/oauth/consent">
    <input type="hidden" name="proof" value="${esc(proof)}">
    ${clientType === 'CIMD' ? '<p>客户端标识</p><code>' + esc(clientId) + '</code>' : ''}
    ${clientKind(uri) ? '' : '<label class="grant-choice"><input type="checkbox" name="verified" value="yes" required><span>新客户端，身份未经 Hub 背书。我已在发起连接的应用中核实上面的完整回调地址。</span></label>'}
    <fieldset><legend>选择 AI 实例和项目</legend>
    ${rows || '<p>暂无可用实例。请先在控制台添加 AI，并分配项目权限。</p>'}</fieldset>
    <label>连接有效期<select name="days"><option value="1">1 天</option><option value="7">7 天</option><option value="30" selected>30 天</option></select></label>
    <p>授权仅限所选项目，最长 30 天，不超过实例有效期。可在「连接管理」中单独撤销，最终审批权仍归你。</p>
    <div class="actions"><button name="decision" value="deny" class="soft" formnovalidate>拒绝</button>
    <button name="decision" value="allow" class="primary" ${rows ? '' : 'disabled'}>确认授权</button></div>
    </form></section></main></body></html>`
}
