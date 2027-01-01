import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (f) => readFileSync(f, 'utf8')
const { version } = JSON.parse(read(join(root, 'package.json')))
if (
  process.platform !== 'win32' ||
  process.arch !== 'x64' ||
  !process.version.startsWith('v24.')
)
  throw Error('请使用 Windows x64 版 Node.js 24 构建')
const cli = process.env.npm_execpath
if (!cli || !existsSync(cli)) throw Error('请使用 npm run pack:windows')
const nodeLicense =
  process.env.NODE_LICENSE_FILE || join(dirname(process.execPath), 'LICENSE')
if (!existsSync(nodeLicense) || !read(nodeLicense).includes('Node.js'))
  throw Error('请指定对应 Node.js 发行版的 NODE_LICENSE_FILE')
const out = resolve(process.env.HUB_OUTPUT_DIR || join(root, 'dist'))
const name = 'MemoryHub-' + version + '-win-x64'
mkdirSync(out, { recursive: true })
const temp = mkdtempSync(join(root, 'dist-build-'))
const stage = join(temp, name)
for (const d of ['panel', 'runtime'])
  mkdirSync(join(stage, d), { recursive: true })
const service =
  'agents auth backup capabilities clients connections connectivity dispatch duo github host live management oauth panel server stdio storage'
    .split(' ')
    .map((n) => n + '.mjs')
const ui =
  'index.html app.js check.js live.js manage.js setup.js setup.css style.css'
    .split(' ')
    .map((n) => 'panel/' + n)
for (const f of [
  ...service,
  ...ui,
  'package.json',
  'package-lock.json',
  'README.md',
  'LICENSE',
  'panel/icons.json',
])
  copyFileSync(join(root, f), join(stage, f))
copyFileSync(join(root, '使用说明.txt'), join(stage, 'QuickStart.txt'))
writeFileSync(
  join(stage, 'Start.cmd'),
  read(join(root, 'Start.cmd')).replace(/\r?\n/g, '\r\n'),
)
copyFileSync(process.execPath, join(stage, 'runtime/node.exe'))
copyFileSync(nodeLicense, join(stage, 'runtime/LICENSE'))
const install = join(temp, 'install')
mkdirSync(install)
for (const f of ['package.json', 'package-lock.json'])
  copyFileSync(join(root, f), join(install, f))
execFileSync(
  process.execPath,
  [
    cli,
    'ci',
    '--omit=dev',
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    '--prefer-offline',
  ],
  { cwd: install, stdio: 'inherit' },
)
const modules = join(install, 'node_modules')
cpSync(modules, join(stage, 'node_modules'), {
  recursive: true,
  filter: (f) => f !== join(modules, 'lucide-static'),
})
const lucide = 'node_modules/lucide-static/'
mkdirSync(join(stage, lucide, 'icons'), { recursive: true })
const icons = JSON.parse(read(join(stage, 'panel/icons.json')))
for (const path of [
  'LICENSE',
  'package.json',
  ...icons.map((i) => 'icons/' + i + '.svg'),
]) {
  copyFileSync(join(install, lucide, path), join(stage, lucide, path))
}
const deps = Object.entries(
  JSON.parse(read(join(stage, 'package-lock.json'))).packages,
)
  .filter(([k]) => k.startsWith('node_modules/'))
  .map(
    ([k, v]) =>
      '- ' +
      k.split('node_modules/').at(-1) +
      ' ' +
      v.version +
      ' · ' +
      v.license,
  )
  .sort()
writeFileSync(
  join(stage, 'THIRD_PARTY.md'),
  '# Third-party notices\n\nNode.js ' +
    process.version +
    ' · runtime/LICENSE\n\nDependency notices are retained in node_modules. Versions follow package-lock.json.\n\n' +
    deps.join('\n') +
    '\n',
)
const zip = join(out, name + '.zip')
execFileSync(
  join(process.env.SystemRoot, 'System32', 'tar.exe'),
  ['-a', '-cf', zip, '-C', temp, name],
  { stdio: 'inherit' },
)
const hash = createHash('sha256').update(readFileSync(zip)).digest('hex')
writeFileSync(join(out, 'SHA256SUMS.txt'), hash + '  ' + basename(zip) + '\n')
console.log(zip, hash)
