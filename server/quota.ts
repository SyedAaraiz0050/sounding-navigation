import type { Pool } from 'pg'
import { z } from 'zod'
import { tx, type DB } from './db'
import { Fault, requireThat } from './fault'
import { randomUUID } from 'node:crypto'

export const limits = {
  total: 50,
  daily: 20,
  server: 90,
  normal: 75,
  ai: 8,
  places: 16,
  routes: 16,
  embeddings: 8,
} as const
export type Scope = 'review' | 'development'
export type Service = 'places' | 'geocode' | 'routes' | 'ai' | 'embeddings' | 'browser' | 'voice'
export type Identity = { owner: string; network: string; subject: string; scope: Scope }
export type Context = Identity & { journey: string; recovery: boolean }
type Rule = [string, string, number, number]
const hour = 3600,
  day = 86400
export async function serial(db: DB) {
  // One short critical section at review scale. No network I/O inside it.
  await db.query('select pg_advisory_xact_lock(531106)')
}
// A temporary, nonnegative safety margin covers work on the same Google
// project before this deployment. Never mutate the historical ledger. The
// reserve can only reduce capacity and expires without a deployment or reset.
const allowance = z.int().min(0).max(100)
const externalSchema = z.strictObject({
  until: z.iso.datetime(),
  places: allowance,
  routes: allowance,
  geocode: allowance,
  browser: allowance,
})
export function externalReserve(
  service: string,
  source = process.env.MAPS_WINDOW_RESERVE,
  now = Date.now(),
) {
  if (!source) return
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    throw new Fault('MAP_CONFIG', 503)
  }
  const r = externalSchema.safeParse(value)
  requireThat(r.success, 'MAP_CONFIG', 503)
  const until = Date.parse(r.data.until)
  const n = r.data[service as Exclude<keyof typeof r.data, 'until'>]
  return typeof n === 'number' && n > 0 && until > now
    ? { n, retry: Math.ceil((until - now) / 1000) }
    : undefined
}
export async function windowCount(db: DB, kind: string, scope: string, secs: number) {
  const { rows } = await db.query(
    `select count(*)::int as n,ceil(extract(epoch from (min(happened)+$3*interval '1 second'-now())))::int as retry
 from quota_windows where kind=$1 and scope=$2 and happened>now()-$3*interval '1 second' and (until_time is null or until_time>now())`,
    [kind, scope, secs],
  )
  const n = Number(rows[0].n),
    retry = Math.max(1, Number(rows[0].retry))
  const margin = kind === 'provider' ? externalReserve(scope) : undefined
  if (!margin) return { n, retry }
  return { n: n + margin.n, retry: n ? Math.min(retry, margin.retry) : margin.retry }
}
export async function guard(db: DB, rules: Rule[], code = 'SLOW_DOWN') {
  for (const [kind, scope, max, secs] of rules) {
    const { n, retry } = await windowCount(db, kind, scope, secs)
    if (n >= max) throw new Fault(code, 429, 'wait', retry)
  }
}
export async function mark(db: DB, kind: string, scope: string, lease?: number) {
  const { rows } = await db.query(
    `insert into quota_windows(kind,scope,until_time)
 values($1,$2,now()+$3*interval '1 second') returning id`,
    [kind, scope, lease ?? null],
  )
  return rows[0].id as string
}
export async function apiLimit(pool: Pool, id: Identity) {
  await tx(pool, async (db) => {
    await serial(db)
    await guard(db, [
      ['api', id.subject, 60, 60],
      ['api-net', id.network, 120, 60],
    ])
    await mark(db, 'api', id.subject)
    await mark(db, 'api-net', id.network)
  })
}
export async function capacity(db: DB, scope: Scope) {
  const row = (await db.query('select used from admission_budget where scope=$1', [scope])).rows[0]
  requireThat(row, 'LEDGER_UNAVAILABLE', 503)
  const daily = await windowCount(db, 'start', scope, day)
  const available = []
  for (const k of ['places', 'routes', 'geocode', 'browser']) {
    const count = await windowCount(db, 'provider', k, day)
    available.push({ service: k, left: limits.normal - count.n, retry: count.retry })
  }
  const open = (
    await db.query(
      "select ceil(extract(epoch from max(retry_at)-now())) as retry from circuits where retry_at>now() and service in ('places','routes','geocode','browser')",
    )
  ).rows[0]
  const blocked = available.find(
    (k) => k.left < (k.service === 'places' || k.service === 'routes' ? 3 : 1),
  )
  return {
    total: limits.total,
    daily: limits.daily,
    left: limits.total - row.used,
    today: Math.max(0, limits.daily - daily.n),
    retry: daily.retry,
    providerWait: blocked?.retry || Number(open?.retry) || 0,
  }
}
export async function admit(db: DB, id: Identity, enabled: boolean) {
  requireThat(enabled, 'STARTS_PAUSED', 503)
  await serial(db)
  const budget = await db.query('select used from admission_budget where scope=$1 for update', [
    id.scope,
  ])
  requireThat(budget.rows[0], 'LEDGER_UNAVAILABLE', 503)
  const current = await capacity(db, id.scope)
  if (!current.left) throw new Fault('DEMO_LIMIT_REACHED', 429, 'view_recording')
  if (!current.today) throw new Fault('DAILY_LIMIT', 429, 'wait', current.retry)
  if (current.providerWait) throw new Fault('MAP_LIMIT', 429, 'wait', current.providerWait)
  await guard(db, [['start-owner', id.subject, 2, 600]], 'START_BURST')
  await guard(db, [['start-net', id.network, 8, hour]], 'START_NETWORK_HOUR')
  await db.query('update admission_budget set used=used+1 where scope=$1', [id.scope])
  await mark(db, 'start', id.scope)
  await mark(db, 'start-owner', id.subject)
  await mark(db, 'start-net', id.network)
  return (
    await db.query(
      "insert into journeys(owner,expires) values($1,now()+interval '30 minutes') returning id",
      [id.owner],
    )
  ).rows[0].id as string
}
export async function own(db: DB, id: Identity, journey: string, lock = false) {
  const { rows } = await db.query(
    `select j.* from journeys j join users u on j.owner=u.id where j.id=$1 and j.owner=$2 and not ended and j.expires>now() and u.expires>now() ${lock ? 'for update of j' : ''}`,
    [journey, id.owner],
  )
  requireThat(rows[0], 'JOURNEY_EXPIRED', 404, 'new_trip')
}
export async function extend(db: DB, id: Identity, journey: string, active = false) {
  await own(db, id, journey, true)
  await db.query(
    "update journeys set expires=least(created+interval '8 hours',now()+$2*interval '1 minute') where id=$1",
    [journey, active ? 120 : 30],
  )
  if (active)
    await db.query('update trips set expires=(select expires from journeys where id=$1) where id=$1', [
      journey,
    ])
}
export async function beforeCall(db: DB, id: Context, service: Service) {
  await serial(db)
  await own(db, id, id.journey)
  const { rows } = await db.query(
    'select failures,retry_at,retry_at>now() as blocked from circuits where service=$1 for update',
    [service],
  )
  if (rows[0]?.blocked)
    throw new Fault(
      'SERVICE_COOLDOWN',
      429,
      'wait',
      Math.max(1, Math.ceil((+rows[0].retry_at - Date.now()) / 1000)),
    )
  if (rows[0]?.retry_at)
    await db.query(
      "update circuits set failures=-1,retry_at=now()+interval '60 seconds' where service=$1",
      [service],
    )
  const group = service === 'geocode' ? 'places' : service
  if (service === 'voice') {
    await guard(
      db,
      [
        ['voice', id.subject, 10, 60],
        ['voice', id.subject, 40, day],
        ['voice-net', id.network, 64, hour],
        ['trip-voice', id.journey, 20, day],
      ],
      'VOICE_LIMIT',
    )
    await mark(db, 'voice', id.subject)
    await mark(db, 'voice-net', id.network)
  } else if (service === 'ai' || service === 'embeddings') {
    await guard(
      db,
      [
        ['ai', id.subject, 6, 60],
        ['ai', id.subject, 30, day],
        ['trip-' + group, id.journey, limits[group as 'ai' | 'embeddings'], day],
      ],
      'AI_LIMIT',
    )
    await mark(db, 'ai', id.subject)
  } else {
    await guard(
      db,
      [
        ['provider', service, id.recovery ? limits.server : limits.normal, day],
        ['maps', id.subject, 20, 60],
        ['maps', id.subject, 100, day],
        [
          'trip-' + group,
          id.journey,
          group === 'browser' ? 3 : group === 'routes' ? limits.routes : limits.places,
          day,
        ],
      ],
      'MAP_LIMIT',
    )
    await mark(db, 'provider', service)
    await mark(db, 'maps', id.subject)
  }
  await mark(db, 'trip-' + group, id.journey)
}
export async function recordHealth(pool: Pool, service: Service, ok: boolean, retry?: number) {
  await tx(pool, async (db) => {
    await serial(db)
    if (ok) {
      await db.query(
        'delete from circuits where service=$1 and (retry_at is null or retry_at<=now() or failures=-1)',
        [service],
      )
      return
    }
    await db.query(
      `insert into circuits(service,failures,retry_at) values ($1,1,now()+$2*interval '1 second')
 on conflict(service) do update set failures=case when circuits.failures=-1 then 3 else circuits.failures+1 end,
 retry_at=greatest(circuits.retry_at,case when $2::int is not null then now()+$2*interval '1 second' when circuits.failures>=2 or circuits.failures=-1 then now()+interval '60 seconds' end)`,
      [service, retry ?? null],
    )
  })
}
export async function heavy<T>(
  pool: Pool,
  id: Context,
  type: 'ai' | 'quote' | 'lookup' | 'voice',
  fn: () => Promise<T>,
) {
  const leases = await tx(pool, async (db) => {
    await serial(db)
    await own(db, id, id.journey)
    const rules: Rule[] = [
      ['heavy', 'all', 6, 60],
      ['heavy', id.subject, 2, 60],
    ]
    if (type !== 'lookup') rules.push(['heavy-' + type, id.journey, 1, 60])
    await guard(db, rules, 'BUSY')
    const ids = []
    for (const [kind, scope] of rules) ids.push(await mark(db, kind, scope, 45))
    return ids
  })
  try {
    return await fn()
  } finally {
    await pool.query('delete from quota_windows where id=any($1::uuid[])', [leases])
  }
}
export const operationId = () => randomUUID()
