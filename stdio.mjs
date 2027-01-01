import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const endpoint = process.env.HUB_MCP_URL || 'http://127.0.0.1:8789/mcp'
const target = new URL(endpoint)
if (
  target.username ||
  target.password ||
  target.search ||
  target.hash ||
  target.pathname !== '/mcp' ||
  target.href !== endpoint ||
  !(
    target.protocol === 'https:' ||
    (target.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
  )
)
  throw Error('HUB_MCP_URL 仅接受本机 HTTP 或远程 HTTPS 的 /mcp 地址')
export async function bridge(token, local, fetcher = fetch) {
  if (!/^amh_[a-f0-9]{64}$/.test(token || ''))
    throw Error('请通过凭据管理器设置 HUB_TOKEN')
  const info = { name: 'memory-hub-stdio', version: '5.1.0' }
  const upstream = new Client(info)
  const server = new Server(info, { capabilities: { tools: {} } })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: (url, init) => {
      if (String(url) !== endpoint) throw Error('Unexpected endpoint')
      const headers = new Headers(init.headers)
      headers.set('Authorization', 'Bearer ' + token)
      return fetcher(url, { ...init, headers, redirect: 'error' })
    },
  })
  await upstream.connect(transport)
  server.setRequestHandler(ListToolsRequestSchema, () => upstream.listTools())
  server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
    upstream.callTool({ name: params.name, arguments: params.arguments || {} }),
  )
  server.onclose = () => void upstream.close()
  await server.connect(local)
  return server
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const token = process.env.HUB_TOKEN
  delete process.env.HUB_TOKEN
  try {
    await bridge(token, new StdioServerTransport())
  } catch {
    console.error('连接失败，请检查网络与 HUB_TOKEN 实例凭据。')
    process.exit(1)
  }
}
