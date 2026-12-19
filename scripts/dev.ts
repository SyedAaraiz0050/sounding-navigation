import './env'
import { createServer } from 'vite'
import { runtime } from '../server/runtime'
import { stubMaps } from '../tests/fixtures'
const offline = process.env.LOCAL_FIXTURES === 'true'
const { app, pool } = runtime(
  offline ? stubMaps({ emptyOnce: process.env.TEST_EMPTY === '1' }).maps : undefined,
)
const api = app.listen(4174, '127.0.0.1')
const vite = await createServer({ server: { port: 5173 } })
await vite.listen()
console.info(
  offline ? 'Local synthetic map fixtures · no external calls' : 'Provider mode · check configuration',
)
vite.printUrls()
process.once('SIGINT', async () => {
  api.close()
  await vite.close()
  await pool.end()
})
