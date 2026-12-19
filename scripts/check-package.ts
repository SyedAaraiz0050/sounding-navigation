import './env'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import request from 'supertest'
import { isolate } from '../tests/cluster'
import { fresh, hash } from '../server/security'
import { promptHash } from '../server/contract'

const id = (await readFile('.tmp/deployment/latest', 'utf8')).trim()
assert.match(id, /^[0-9a-f]{12}$/)
const stage = resolve('.tmp', 'deployment', id)
const output = process.argv.includes('--output')
const built = join(stage, '.vercel', 'output')
const root = output ? join(built, 'functions', 'index.func') : stage
const assets = output ? join(built, 'static') : join(root, 'public')
const handler = join(root, 'server.js')
await stat(handler)
const index = await readFile(join(assets, 'index.html'), 'utf8')
for (const [, name] of index.matchAll(/(?:src|href)="(\/assets\/[a-zA-Z0-9._-]+)"/g))
  await stat(join(assets, name!))
const inventory = await readdir(join(assets, 'assets'))
assert(inventory.some((f) => /^microphone-[\w-]+\.js$/.test(f)))
assert(inventory.some((f) => /^voice-cues-[\w-]+\.mp3$/.test(f)))
assert(
  inventory.every((f) =>
    /^(?:(?:index|dist|microphone)-[\w-]+\.js|index-[\w-]+\.css|mark-[\w-]+\.svg|overview-[\w-]+\.webp|inter-latin-wght-normal-[\w-]+\.woff2|voice-cues-[\w-]+\.mp3)$/.test(
      f,
    ),
  ),
)
const files = [handler, ...(await readdir(join(assets, 'assets'))).map((f) => join(assets, 'assets', f))]
for (const file of files) {
  const blob = await readFile(file)
  for (const k of [
    'OPENAI_API_KEY',
    'GOOGLE_MAPS_SERVER_KEY',
    'GOOGLE_MAPS_BROWSER_KEY',
    'SESSION_SECRET',
    'ACCESS_CODE_SHA256',
    'DATABASE_URL',
    'CRON_SECRET',
  ]) {
    const v = process.env[k]
    if (v && v.length > 10 && !/^\s*$/.test(v)) assert(!blob.includes(v), 'Remove private build data')
  }
  if (file !== handler) assert(!blob.includes('GOOGLE_MAPS_SERVER_KEY'))
}
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    "const m=await import('./server.js'); if(typeof m.default!=='function')process.exit(1)",
  ],
  { cwd: root, stdio: 'pipe' },
)
const db = await isolate()
const url = new URL(process.env.TEST_DATABASE_URL!)
url.searchParams.set('options', '-c search_path=' + db.schema)
const origin = 'http://127.0.0.1:5173',
  code = fresh()
Object.assign(process.env, {
  DATABASE_URL: url.toString(),
  APP_ORIGIN: origin,
  SESSION_SECRET: fresh(),
  ACCESS_CODE_SHA256: hash(code),
  MAPS_ENABLED: 'false',
  AI_ENABLED: 'false',
  ENABLE_STARTS: 'false',
  VERCEL: '0',
})
try {
  const app = (await import(pathToFileURL(handler).href)).default
  const visitor = request.agent(app)
  const rootPage = await visitor
    .get('/')
    .expect('Content-Type', /text\/html/)
    .expect(200)
  assert.equal(rootPage.text, index)
  await visitor.get('/api/v1/missing').expect(401)
  await visitor.get('/not-a-public-asset').expect(404)
  await visitor.get('/api/v1/health').expect(200)
  await visitor.get('/api/v1/evaluation').expect(401)
  await visitor.post('/api/v1/sessions').set('Origin', origin).send({ code }).expect(201)
  const result = await visitor.get('/api/v1/evaluation').expect(200)
  assert.equal(result.body.winner, 'gpt-6.2-sol')
  assert.equal((await db.pool.query('select count(*) as n from users')).rows[0].n, '1')
  assert((await readFile(handler, 'utf8')).includes(promptHash))
  console.log('Verified static assets, ESM, PostgreSQL health, access boundary and measured report.')
} finally {
  await db.close()
}
