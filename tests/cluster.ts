import { randomUUID } from 'node:crypto'
import { poolFor, migrate } from '../server/db'
import type { Pool } from 'pg'
export async function isolate() {
  const url = process.env.TEST_DATABASE_URL
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
    throw new Error('A loopback TEST_DATABASE_URL is required for integration tests')
  const schema = 'spec_' + randomUUID().replaceAll('-', '')
  const admin = poolFor(url)
  await admin.query('create schema ' + schema)
  const pool = poolFor(url, schema)
  async function close() {
    await pool.end()
    await admin.query('drop schema ' + schema + ' cascade')
    await admin.end()
  }
  try {
    const path = (await pool.query('show search_path')).rows[0].search_path
    if (path !== schema) throw new Error('Unsafe test schema search path')
    await migrate(pool)
  } catch (error) {
    await close()
    throw error
  }
  return { pool, close, schema }
}
export async function owner(pool: Pool) {
  const id = (await pool.query("insert into users(expires) values(now()+interval '1 day') returning id"))
    .rows[0].id as string
  return { owner: id, network: randomUUID(), subject: randomUUID(), scope: 'review' as const }
}
