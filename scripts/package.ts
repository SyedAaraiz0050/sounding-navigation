/**
 * Run after the client build. Express's static builder collects files at the
 * start of a deployment, before a backend build command has created them.
 * Stage only public assets, an ESM handler and npm's locked dependencies.
 */
import { readFile, writeFile, mkdir, cp, readdir, stat } from 'node:fs/promises'
import { build } from 'vite'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

function sourceRevision() {
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    if (git('status', '--porcelain')) return 'working-tree'
    const sha = git('rev-parse', 'HEAD')
    if (/^[a-f0-9]{40}$/.test(sha)) return sha.slice(0, 10)
  } catch {
    /* Archives need no Git installation. */
  }
  return 'unversioned'
}
const release = sourceRevision()
// Dedicated, short-lived operator builds count their starts separately.
// Provider quotas and money still go through the same hosted ledger.
const validation = process.argv.includes('--validate-live')
if (validation && !/^[a-f0-9]{10}$/.test(release))
  throw Error('Live checks require a clean source revision')

const root = resolve('.tmp', 'deployment')
const id = createHash('sha256').update(String(Date.now())).digest('hex').slice(0, 12)
const target = join(root, id)
await mkdir(root, { recursive: true })
await mkdir(target)
await stat('public/index.html')
const shell = await readFile('public/index.html', 'utf8')
await cp('public', join(target, 'public'), { recursive: true })
await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  define: {
    __SOUNDING_VALIDATION__: JSON.stringify(validation),
    __SOUNDING_HTML__: JSON.stringify(shell),
    'process.env.SOUNDING_RELEASE': JSON.stringify(release),
  },
  build: {
    ssr: 'server.ts',
    emptyOutDir: false,
    outDir: target,
    minify: false,
    sourcemap: false,
    rolldownOptions: { output: { entryFileNames: 'server.js', format: 'es' } },
  },
})
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const config = JSON.parse(await readFile('vercel.json', 'utf8'))
// The Vercel source is the staged directory. Never link or upload the working tree.
const write = (name: string, value: object) =>
  writeFile(join(target, name), JSON.stringify(value, null, 2) + '\n')
await write('package.json', { ...pkg, scripts: {} })
await cp('package-lock.json', join(target, 'package-lock.json'))
await write('vercel.json', {
  ...config,
  installCommand: 'npm ci --omit=dev --ignore-scripts --no-fund --no-audit',
  buildCommand: 'node --check server.js',
})
const files = await readdir(target)
if (
  !files.includes('server.js') ||
  files.some(
    (f) => !['public', 'server.js', 'package.json', 'package-lock.json', 'vercel.json'].includes(f),
  )
)
  throw Error('Review unexpected release output')
const file = join(target, 'server.js')
const code = (await readFile(file, 'utf8')).replace(
  /export \{ (\w+) as default \};?\s*$/,
  'export default $1;\n',
)
if (!code.includes('export default ')) throw Error('Missing Express default export')
await writeFile(file, code)
if (/from ['"]\.{1,2}\//.test(code) || !code.includes('export '))
  throw Error('Handler must be a self-contained ESM entry point')
await writeFile(join(root, 'latest'), id + '\n')
console.log(
  'Prepared .tmp/deployment/' + id,
  'from',
  release,
  validation ? 'operator verification' : 'review',
)
