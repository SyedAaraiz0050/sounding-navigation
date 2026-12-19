import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { isolate, owner } from './cluster'
import { migrate, tx } from '../server/db'
import { admit, beforeCall, recordHealth, externalReserve, capacity } from '../server/quota'
import { candidates, ceiling, expiry, price, ratesVersion, reserve, settle } from '../server/money'
const grant = { enabled: true, until: expiry, verifiedRates: ratesVersion, limitNano: 50000000000 }
const m = 'gpt-6.3-astra'
it('computes distinct cache buckets and 360 worst-case reservations', () => {
  expect(price(m, { input: 3000, read: 1000, write: 1000, output: 600 })).toBe(42400000)
  expect(candidates.map(ceiling)).toEqual([850000, 8500000, 17000000, 68000000])
  expect(candidates.reduce((v, k) => v + 90 * ceiling(k), 0)).toBe(8491500000)
  expect(() => price(m, { input: 3, read: 2, write: 2, output: 0 })).toThrow()
})
describe.runIf(!!process.env.TEST_DATABASE_URL)('persistent budgets', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-18T20:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })
  it('applies external map reservations to admission and dispatch without mutating provider usage or resetting counters', async () => {
    const { pool, close } = await isolate()
    try {
      const id = await owner(pool)
      const journey = await tx(pool, (db) => admit(db, id, true))
      const start = Date.now(),
        until = new Date(start + 30000).toISOString()
      const reserve = { places: 75, routes: 13, geocode: 1, browser: 3, until }
      vi.stubEnv('MAPS_WINDOW_RESERVE', JSON.stringify(reserve))
      expect(await tx(pool, (db) => capacity(db, 'review'))).toMatchObject({
        providerWait: 30,
        left: 49,
      })
      await expect(tx(pool, (db) => admit(db, id, true))).rejects.toThrow('MAP_LIMIT')
      const dispatch = () =>
        tx(pool, (db) => beforeCall(db, { ...id, journey, recovery: false }, 'places'))
      await expect(dispatch()).rejects.toThrow('MAP_LIMIT')
      expect(
        (await pool.query("select count(*) as n from quota_windows where kind='provider'")).rows[0].n,
      ).toBe('0')
      for (const invalid of ['broken', '{}', JSON.stringify({ ...reserve, routes: -1 })]) {
        expect(() => externalReserve('routes', invalid)).toThrow('MAP_CONFIG')
      }
      vi.setSystemTime(start + 30000)
      expect(await tx(pool, (db) => capacity(db, 'review'))).toMatchObject({ providerWait: 0, left: 49 })
      await dispatch()
      expect(
        (await pool.query("select count(*) as n from quota_windows where kind='provider'")).rows[0].n,
      ).toBe('1')
    } finally {
      await close()
    }
  })
  it('admits the 50th start exactly once and retains it through owner deletion and migration', async () => {
    const { pool, close } = await isolate()
    try {
      const ids = await Promise.all([owner(pool), owner(pool)])
      await pool.query("update admission_budget set used=49 where scope='review'")
      const race = await Promise.allSettled(ids.map((id) => tx(pool, (db) => admit(db, id, true))))
      expect(race.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
      await pool.query('delete from users')
      await migrate(pool)
      const id = await owner(pool)
      await expect(tx(pool, (db) => admit(db, id, true))).rejects.toThrow('DEMO_LIMIT_REACHED')
      expect(
        (await pool.query("select used from admission_budget where scope='development'")).rows[0].used,
      ).toBe(0)
    } finally {
      await close()
    }
  })
  it('keeps admissions, settled spend and completed reservations monotonic even on direct SQL update', async () => {
    const { pool, close } = await isolate()
    try {
      const key = randomUUID()
      await tx(pool, (db) => reserve(db, grant, 'hosted', key, m))
      await settle(pool, 'hosted', key, { input: 200, output: 16, read: 0, write: 0 })
      await tx(pool, async (db) => admit(db, await owner(pool), true))
      await expect(
        pool.query("update admission_budget set used=0 where scope='review'"),
      ).rejects.toThrow('cannot move backwards')
      await expect(pool.query("update budgets set settled=0 where bucket='hosted'")).rejects.toThrow(
        'fixed',
      )
      await expect(pool.query("update budgets set cap=cap+1 where bucket='hosted'")).rejects.toThrow(
        'fixed',
      )
      await expect(
        pool.query('update reservations set actual=null where key=$1', [key]),
      ).rejects.toThrow('exactly once')
    } finally {
      await close()
    }
  })
  it('blocks 21st start for 24 hours, withholds service capacity at 75, denies even recovery at 90', async () => {
    const { pool, close } = await isolate()
    try {
      const id = await owner(pool)
      await pool.query(
        "insert into quota_windows(kind,scope) select 'start','review' from generate_series(1,20)",
      )
      await expect(tx(pool, (db) => admit(db, id, true))).rejects.toThrow('DAILY_LIMIT')
      await pool.query("update quota_windows set happened=now()-interval '24 hours'")
      const journey = await tx(pool, (db) => admit(db, id, true))
      await pool.query(
        "insert into quota_windows(kind,scope) select 'provider','routes' from generate_series(1,75)",
      )
      await expect(tx(pool, (db) => admit(db, id, true))).rejects.toThrow('MAP_LIMIT')
      const request = (recovery: boolean) =>
        tx(pool, (db) => beforeCall(db, { ...id, journey, recovery }, 'routes'))
      await expect(request(false)).rejects.toThrow('MAP_LIMIT')
      for (let i = 0; i < 15; i++) await request(true)
      await expect(request(true)).rejects.toThrow('MAP_LIMIT')
      for (let i = 0; i < 3; i++) await recordHealth(pool, 'places', false)
      await expect(
        tx(pool, (db) => beforeCall(db, { ...id, journey, recovery: true }, 'places')),
      ).rejects.toThrow('SERVICE_COOLDOWN')
    } finally {
      await close()
    }
  })
  it('serializes the last reservation across buckets and keeps unknown debits outstanding', async () => {
    const { pool, close } = await isolate()
    try {
      const keys = [randomUUID(), randomUUID()]
      const race = await Promise.allSettled(
        keys.map((key, i) =>
          tx(pool, (db) =>
            reserve(db, { ...grant, limitNano: 68000000 }, i ? 'hosted' : 'benchmark', key, m),
          ),
        ),
      )
      const i = race.findIndex((v) => v.status === 'fulfilled')
      expect(race.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
      expect((await pool.query("select held from budgets where bucket='all'")).rows[0].held).toBe(
        '68000000',
      )
      const key = keys[i]!,
        bucket = i ? 'hosted' : 'benchmark'
      await expect(tx(pool, (db) => reserve(db, grant, bucket, key, m))).rejects.toThrow(
        'ALREADY_DISPATCHED',
      )
      const usage = { input: 2000, read: 0, write: 0, output: 100 }
      for (let j = 0; j < 2; j++) expect(await settle(pool, bucket, key, usage)).toBe(20000000)
      expect((await pool.query("select held,settled from budgets where bucket='all'")).rows[0]).toEqual({
        held: '0',
        settled: '20000000',
      })
      for (const invalid of [{ enabled: false }, { until: 0 }, { verifiedRates: 'unknown' }]) {
        await expect(
          tx(pool, (db) => reserve(db, { ...grant, ...invalid }, bucket, randomUUID(), m)),
        ).rejects.toThrow('AI_DISABLED')
      }
      await pool.query("update budgets set settled=9000000000 where bucket='development'")
      await expect(
        tx(pool, (db) => reserve(db, grant, 'development', randomUUID(), m, true)),
      ).rejects.toThrow('AI_LIMIT')
    } finally {
      await close()
    }
  })
})
