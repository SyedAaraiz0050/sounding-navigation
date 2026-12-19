import { Pool, type PoolClient } from 'pg'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
export type DB = PoolClient
export function poolFor(url: string, schema = 'public') {
  if (!url || !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Database configuration missing')
  return new Pool({
    connectionString: url,
    enableChannelBinding: true,
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000,
    ...(schema === 'public' ? {} : { options: `-c search_path=${schema}` }),
  })
}
export async function tx<T>(pool: Pool, run: (db: DB) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('begin')
    await db.query("set local statement_timeout='5s'")
    const result = await run(db)
    await db.query('commit')
    return result
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}
export async function migrate(pool: Pool) {
  await tx(pool, async (db) => {
    await db.query('select pg_advisory_xact_lock(531105)')
    await db.query('create table if not exists migrations (name text primary key, hash text not null)')
    for (const name of (await readdir('db')).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()) {
      const sql = await readFile('db/' + name, 'utf8')
      const hash = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex')
      const prev = (await db.query('select hash from migrations where name=$1', [name])).rows[0]
      if (prev) {
        if (prev.hash !== hash) throw new Error('Modified migration ' + name)
        continue
      }
      await db.query(sql)
      await db.query('insert into migrations values($1,$2)', [name, hash])
    }
  })
}
// A delayed replay must not reveal a stale itinerary after its parent expired.
// Keep the key to prevent a second write, but stop returning any obsolete payload.
// This predicate is shared by read-time enforcement and physical cleanup.
export const obsoleteReceipt = `m.result ? 'plan' and not exists (
 select 1 from journeys j
 where j.id=coalesce(m.result->>'journey',m.result->>'id')::uuid
 and j.owner=m.owner and not j.ended and j.expires>now()
 and case when m.result ? 'journey' then exists (
   select 1 from drafts d where d.journey=j.id and d.id=(m.result->>'id')::uuid
   and d.version=(m.result->>'version')::int and d.expires>now()
 ) else exists (
   select 1 from trips t where t.id=j.id and t.phase<>'ended'
   and t.revision=(m.result->>'revision')::int and t.expires>now()
 ) end
)`

export async function clean(db: DB) {
  for (const table of ['quotes', 'drafts', 'history', 'journeys', 'mutation_receipts', 'users']) {
    await db.query(`delete from ${table} where expires <= now()`)
  }
  await db.query(`update mutation_receipts m set status=null,result=null where ${obsoleteReceipt}`)
  await db.query("delete from evaluation_events where created < now()-interval '7 days'")
  await db.query(
    "delete from quota_windows where happened < now()-interval '24 hours' or until_time<=now()",
  )
}
