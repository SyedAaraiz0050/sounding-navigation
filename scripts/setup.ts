import { randomBytes, createHash } from 'node:crypto'
import { mkdir, writeFile, readFile, access } from 'node:fs/promises'

const exists = async (s: string) =>
  access(s).then(
    () => true,
    () => false,
  )
if (
  process.env.CI ||
  process.env.VERCEL ||
  (await exists('.env')) ||
  (await exists('.tmp/local-access.txt'))
)
  throw Error('Local setup stopped. Existing settings will never be replaced.')
const random = () => randomBytes(32).toString('base64url')
const code = randomBytes(12).toString('base64url'),
  password = random()
const digest = createHash('sha256').update(code).digest('hex')
const url = 'postgresql://sounding:' + password + '@127.0.0.1:5433/sounding'
const fields: Record<string, string> = {
  POSTGRES_PASSWORD: password,
  DATABASE_URL: url,
  TEST_DATABASE_URL: url,
  SESSION_SECRET: random(),
  ACCESS_CODE_SHA256: digest,
}
const out = (await readFile('.env.example', 'utf8'))
  .split(/\r?\n/)
  .map((line) => {
    const key = line.split('=')[0]!
    return Object.hasOwn(fields, key) ? key + '=' + fields[key] : line
  })
  .join('\n')
await mkdir('.tmp', { recursive: true })
await writeFile('.env', out, { flag: 'wx', mode: 0o600 })
await writeFile('.tmp/local-access.txt', code + '\n', { flag: 'wx', mode: 0o600 })
console.log(
  'Created local Docker configuration. Your test code is in .tmp/local-access.txt. Keep both files private.',
)
