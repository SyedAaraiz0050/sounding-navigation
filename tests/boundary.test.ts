import { expect, it, describe, vi, afterEach, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { isolate, owner } from './cluster'
import { admit, recordHealth, beforeCall, type Context } from '../server/quota'
import { tx, migrate } from '../server/db'
import { Inference, type Decision } from '../server/openai'
import { ratesVersion, expiry, ceiling } from '../server/money'
import { sanitize, type Event } from '../server/telemetry'

const model = 'gpt-6.2-sol'
const decision: Decision = { kind: 'trip', input: { hasOrigin: true, text: 'fixture-only user text' } }
const cfg = {
  project: 'proj_fixture',
  key: 'sk-fixture-only',
  grant: { enabled: true, until: expiry, verifiedRates: ratesVersion, limitNano: 50e9 },
}
const response = (body: unknown, code = 200, headers = {}) =>
  Response.json(body, { status: code, headers: { 'openai-project': cfg.project, ...headers } })
it('allowlists trace values at runtime, including malformed nested data', () => {
  const canary = 'SECRET-TEST-CANARY'
  for (const k of [
    'stage',
    'outcome',
    'elapsed',
    'attempt',
    'model',
    'cost',
    'hash',
    'usage',
    'private',
    'userQuery',
  ]) {
    const e = {
      stage: 'compute_route',
      outcome: 'invalid',
      elapsed: 11,
      [k]: k === 'usage' ? { input: 9, output: 0, read: 0, write: 0, unused: canary } : canary,
    } as Event
    expect(JSON.stringify(sanitize(e))).not.toContain(canary)
  }
})
describe.runIf(!!process.env.TEST_DATABASE_URL)('provider dispatch boundary with simulated HTTP', () => {
  let db: Awaited<ReturnType<typeof isolate>>, id: Context
  const dispatch = () => ({ bucket: 'development' as const, id, key: randomUUID() })
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-18T20:00:00Z'))
    db = await isolate()
    const who = await owner(db.pool)
    id = {
      ...who,
      scope: 'development',
      journey: await tx(db.pool, (x) => admit(x, { ...who, scope: 'development' }, true)),
      recovery: false,
    }
  })
  afterEach(async () => {
    vi.useRealTimers()
    await db.close()
  })
  it('never contacts the tokenizer or generator when over budget or expired, even after migration', async () => {
    const send = vi.fn<typeof fetch>()
    const client = new Inference(db.pool, cfg, send)
    await db.pool.query("update budgets set settled=cap where bucket='development'")
    await migrate(db.pool)
    await expect(client.call(model, decision, dispatch())).rejects.toThrow('AI_LIMIT')
    expect(send).not.toHaveBeenCalled()
    vi.setSystemTime(expiry)
    await expect(client.call(model, decision, dispatch())).rejects.toThrow('AI_DISABLED')
    expect(send).not.toHaveBeenCalled()
  })
  it('stops duplicate keys and uncertain results before an extra HTTP call and keeps the upper bound', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ input_tokens: 100 }))
      .mockResolvedValueOnce(response({ error: { message: 'test only' } }, 429, { 'retry-after': '90' }))
    const client = new Inference(db.pool, cfg, send)
    const d = dispatch()
    await expect(client.call(model, decision, d)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(2)
    await expect(client.call(model, decision, d)).rejects.toThrow('SERVICE_COOLDOWN')
    await db.pool.query("update circuits set retry_at=now()-interval '1 minute'")
    await expect(client.call(model, decision, d)).rejects.toThrow('ALREADY_DISPATCHED')
    expect(send).toHaveBeenCalledTimes(2)
    expect((await db.pool.query("select held,settled from budgets where bucket='all'")).rows[0]).toEqual(
      { held: String(ceiling(model)), settled: '0' },
    )
  })
  it('models a timeout after provider acceptance without refund, retry, or a raw event body', async () => {
    const abort = new AbortController()
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ input_tokens: 200 }))
      .mockImplementationOnce(async () => {
        abort.abort()
        throw new Error('PRIVATE-REQUEST-CANARY')
      })
    const client = new Inference(db.pool, cfg, send)
    await expect(client.call(model, decision, dispatch(), abort.signal)).rejects.toThrow('AI_TIMEOUT')
    expect(send).toHaveBeenCalledTimes(2)
    const r = await db.pool.query('select * from evaluation_events')
    expect(r.rows[0].outcome).toBe('timeout')
    expect(JSON.stringify(r.rows)).not.toMatch(/PRIVATE|fixture-only/)
    expect((await db.pool.query("select held from budgets where bucket='all'")).rows[0].held).toBe(
      String(ceiling(model)),
    )
  })
  it('settles the actual response and never redispatches a successful key', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ input_tokens: 200 }))
      .mockResolvedValueOnce(
        response({
          model,
          status: 'completed',
          output: [{ type: 'function_call', name: 'propose_trip_v1', arguments: '{}' }],
          usage: {
            input_tokens: 200,
            output_tokens: 10,
            input_tokens_details: { cached_tokens: 50, cache_write_tokens: 10 },
          },
        }),
      )
    const client = new Inference(db.pool, cfg, send),
      d = dispatch()
    const result = await client.call(model, decision, d)
    expect(result.cost).toBe(410000)
    await expect(client.call(model, decision, d)).rejects.toThrow('ALREADY_DISPATCHED')
    expect(send).toHaveBeenCalledTimes(2)
  })
  it('halts before network use if the quota ledger cannot be read', async () => {
    const send = vi.fn<typeof fetch>()
    await db.pool.query('alter table budgets rename to offline_budgets')
    await expect(new Inference(db.pool, cfg, send).call(model, decision, dispatch())).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
  it('protects a provider backoff against a parallel success and permits one recovery probe', async () => {
    await recordHealth(db.pool, 'routes', false, 3600)
    await recordHealth(db.pool, 'routes', true)
    const use = () => tx(db.pool, (x) => beforeCall(x, id, 'routes'))
    await expect(use()).rejects.toThrow('SERVICE_COOLDOWN')
    await db.pool.query("update circuits set retry_at=now()-interval '1 minute'")
    const race = await Promise.allSettled([use(), use()])
    expect(race.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
    await recordHealth(db.pool, 'routes', true)
    await expect(use()).resolves.toBeUndefined()
  })
})
