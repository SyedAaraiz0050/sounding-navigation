import { z } from 'zod'
import type { Pool } from 'pg'
import { tx, type DB } from './db'
import { Fault, requireThat } from './fault'
import { voiceModel, voiceCost, turnBound, type VoiceUsage } from './voice-cost'

// Integer nanodollars per token. Values are the Standard list rates, short cache only.
export const rateCard = {
  'gpt-6-luna': [100, 10, 125, 500],
  'gpt-6.1-terra': [1000, 50, 1250, 5000],
  'gpt-6.2-sol': [2000, 100, 2500, 10000],
  'gpt-6.3-astra': [8000, 400, 10000, 40000],
  'text-embedding-3-small': [20, 20, 20, 0],
} as const
export type Model = keyof typeof rateCard
export const embedding = 'text-embedding-3-small'
export type Planner = Exclude<Model, typeof embedding>
export const candidates = Object.keys(rateCard).filter((m) => m !== embedding) as Planner[]
export const expiry = Date.parse('2027-01-16T00:00:00Z')
export const ratesVersion = '2026-12-18-standard-30m'
export type Bucket = 'hosted' | 'development' | 'benchmark'
export const usageSchema = z
  .strictObject({
    input: z.int().min(1).max(4000),
    read: z.int().nonnegative(),
    write: z.int().nonnegative(),
    output: z.int().min(0).max(700),
  })
  .refine((v) => v.read + v.write <= v.input)
export type Usage = z.infer<typeof usageSchema>
export function price(model: Model, usage: Usage) {
  const [input, read, write, output] = rateCard[model]
  const u = usageSchema.parse(usage)
  if (model === embedding) requireThat(u.input <= 128 && u.output === 0, 'ACCOUNTING_ERROR', 503)
  return (u.input - u.read - u.write) * input + u.read * read + u.write * write + u.output * output
}
export function ceiling(model: Model) {
  return model === embedding
    ? 128 * 20
    : price(model, { input: 4000, read: 0, write: 4000, output: 700 })
}
export type Grant = { enabled: boolean; until: number; verifiedRates: string; limitNano: number }
export function checkGrant(g: Grant) {
  requireThat(
    g.enabled &&
      g.verifiedRates === ratesVersion &&
      Number.isSafeInteger(g.limitNano) &&
      g.limitNano > 0 &&
      Date.now() + 30000 < Math.min(g.until, expiry),
    'AI_DISABLED',
    503,
    'manual_entry',
  )
}
async function lock(db: DB, bucket: Bucket) {
  const { rows } = await db.query(
    "select * from budgets where bucket in ('all',$1) order by bucket for update",
    [bucket],
  )
  requireThat(rows.length === 2, 'LEDGER_UNAVAILABLE', 503, 'manual_entry')
  return rows
}
export async function reserve(
  db: DB,
  g: Grant,
  bucket: Bucket,
  key: string,
  model: Model | typeof voiceModel,
  optional = false,
) {
  const bound = model === voiceModel ? turnBound : ceiling(model)
  const rows = await lock(db, bucket)
  checkGrant(g)
  if (model === voiceModel) {
    requireThat(bucket !== 'benchmark', 'METER_SCOPE', 503)
    // Serialize this sublimit with the main ledger locks. A voice turn can
    // never exhaust the core planner allocation or start an unlimited session.
    const used = (
      await db.query(
        'select coalesce(sum(coalesce(actual,bound)),0) as spent from reservations where bucket=$1 and model=$2',
        [bucket, model],
      )
    ).rows[0]
    requireThat(
      Number(used.spent) + bound <= (bucket === 'hosted' ? 6000000000 : 2000000000),
      'VOICE_LIMIT',
      429,
      'manual_entry',
    )
  }
  let alert = false
  for (const row of rows) {
    const used = Number(row.settled) + Number(row.held),
      cap = Math.min(Number(row.cap), row.bucket === 'all' ? g.limitNano : Infinity)
    if (used + bound > cap || (optional && used >= cap * 0.9))
      throw new Fault('AI_LIMIT', 429, 'manual_entry')
    alert ||= used + bound >= cap * 0.75
  }
  const insert = await db.query(
    'insert into reservations(key,bucket,model,bound) values ($1,$2,$3,$4) on conflict do nothing',
    [key, bucket, model, bound],
  )
  requireThat(insert.rowCount, 'ALREADY_DISPATCHED', 409)
  await db.query("update budgets set held=held+$2 where bucket in ('all',$1)", [bucket, bound])
  return { bound, alert }
}
export async function settle(pool: Pool, bucket: Bucket, key: string, usage: Usage | VoiceUsage[]) {
  return tx(pool, async (db) => {
    await lock(db, bucket)
    const row = (
      await db.query('select * from reservations where key=$1 and bucket=$2 for update', [key, bucket])
    ).rows[0]
    requireThat(row, 'UNKNOWN_RESERVATION', 503)
    const actual =
      row.model === voiceModel ? voiceCost(usage) : price(row.model, usageSchema.parse(usage))
    requireThat(actual <= Number(row.bound), 'ACCOUNTING_ERROR', 503)
    if (row.actual !== null) {
      requireThat(Number(row.actual) === actual, 'SETTLEMENT_CONFLICT', 409)
      return actual
    }
    await db.query("update budgets set held=held-$2,settled=settled+$3 where bucket in ('all',$1)", [
      bucket,
      row.bound,
      actual,
    ])
    await db.query('update reservations set actual=$2 where key=$1', [key, actual])
    return actual
  })
}
