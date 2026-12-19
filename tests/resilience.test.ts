import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isolate, owner } from './cluster'
import { inputStop } from '../domain/trip'
import { admit, type Context } from '../server/quota'
import { tx } from '../server/db'
import { googleMaps, tools } from '../server/maps'
import { fresh, hash, type Config } from '../server/security'
import { fixtures } from './fixtures'
import { answer, seed } from '../server/knowledge'
import { heavy } from '../server/quota'

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { resolve, promise }
}

describe.runIf(!!process.env.TEST_DATABASE_URL)(
  'real guard, isolated PostgreSQL, simulated upstream',
  () => {
    let db: Awaited<ReturnType<typeof isolate>>, config: Config, id: Context
    beforeEach(async () => {
      db = await isolate()
      const who = await owner(db.pool)
      id = { ...who, journey: await tx(db.pool, (x) => admit(x, who, true)), recovery: false }
      config = {
        pool: db.pool,
        origin: 'http://127.0.0.1:5173',
        secret: fresh(),
        codeHash: hash(fresh()),
        admissions: true,
        mapEnabled: true,
        scope: 'review',
        expires: Date.now() + 300000,
        vercel: false,
      }
    })
    afterEach(async () => db.close())
    const search = { stop: inputStop('end', 'mall'), wide: false }
    it('charges exactly one transient retry and never stringifies provider errors', async () => {
      const fail = () => new Response('synthetic ADDRESS-CANARY', { status: 503 })
      const send = vi.fn<typeof fetch>().mockImplementation(async () => fail())
      const t = tools(config, googleMaps('opaque-secret', send), id)
      await expect(t.find(search)).rejects.toMatchObject({ code: 'MAP_UNAVAILABLE' })
      expect(send).toHaveBeenCalledTimes(2)
      expect(
        (
          await db.pool.query(
            "select count(*) as n from quota_windows where kind='provider' and scope='places'",
          )
        ).rows[0].n,
      ).toBe('2')
      const events = (await db.pool.query('select * from evaluation_events order by created')).rows
      expect(events.map((e) => e.attempt)).toEqual([1, 2])
      expect(JSON.stringify(events)).not.toContain('CANARY')
      await expect(t.find(search)).rejects.toMatchObject({ code: 'MAP_UNAVAILABLE' })
      await expect(t.find(search)).rejects.toMatchObject({ code: 'SERVICE_COOLDOWN' })
      expect(send).toHaveBeenCalledTimes(3)
    })
    it('an upstream 429 immediately pauses that provider, admits no new trip and never retries it', async () => {
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('private', { status: 429, headers: { 'retry-after': '90000' } }))
      const t = tools(config, googleMaps('opaque-secret', send), id)
      await expect(t.find(search)).rejects.toMatchObject({ code: 'MAP_LIMIT', after: 90000 })
      await expect(t.find(search)).rejects.toMatchObject({ code: 'SERVICE_COOLDOWN' })
      await expect(tx(db.pool, (x) => admit(x, id, true))).rejects.toThrow('MAP_LIMIT')
      expect(send).toHaveBeenCalledTimes(1)
      expect(
        (await db.pool.query("select used from admission_budget where scope='review'")).rows[0].used,
      ).toBe(1)
    })
    it('won’t query a disabled provider or accept a second expensive operation for the same trip', async () => {
      const send = vi.fn<typeof fetch>()
      await expect(
        tools({ ...config, mapEnabled: false }, googleMaps('dummy', send), id).find(search),
      ).rejects.toThrow('MAP_DISABLED')
      expect(send).not.toHaveBeenCalled()
      const started = latch()
      const release = latch()
      const first = heavy(db.pool, id, 'ai', async () => {
        started.resolve()
        return release.promise
      })
      await started.promise
      try {
        await expect(
          heavy(db.pool, id, 'ai', async () => {
            throw Error('second model ran')
          }),
        ).rejects.toThrow('BUSY')
      } finally {
        release.resolve()
        await first
      }
      expect(await heavy(db.pool, id, 'ai', async () => 1)).toBe(1)
    })
    it('losing a query embedding keeps the same trusted source set and a bogus ID suppresses the answer', async () => {
      await seed(db.pool)
      const where = {
        ...fixtures[0]!,
        name: 'The Rooms',
        address: "9 Bonaventure Ave, St. John's, NL, Canada",
      }
      await db.pool.query(
        "update passages set embedding_model='text-embedding-3-small',embedding=array_fill(0.1::real,ARRAY[1536]) where venue='rooms' and topic='parking'",
      )
      const embed = vi.fn(async () => {
        throw Error('simulated query timeout')
      })
      const fixed = Date.parse('2026-12-19T07:00:00Z')
      const reply = await answer(db.pool, where, 'Blue Zone parking', id, { embed }, fixed)
      expect(embed).toHaveBeenCalledOnce()
      expect(reply.method).toBe('lexical')
      expect(reply.claims.map((c) => c.id).sort()).toEqual(['tr-front', 'tr-side'])
      const malicious = await answer(
        db.pool,
        where,
        'Blue Zone parking',
        id,
        { select: async () => ['tr-front', 'av-parking'] },
        fixed,
      )
      expect(malicious).toMatchObject({ claims: [], reason: 'invalid_selection' })
    })
  },
)
