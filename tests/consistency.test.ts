import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { isolate } from './cluster'
import { stubMaps } from './fixtures'
import { application } from '../server/app'
import { fresh, hash, type Config } from '../server/security'
import { clean, tx } from '../server/db'
import { inputStop, type Draft, type Plan, type Selection } from '../domain/trip'

const origin = 'http://127.0.0.1:5173'
const plan: Plan = {
  stops: [inputStop('start', 'museum'), inputStop('end', 'mall')],
  deadline: null,
  strict: false,
}
let config: Config,
  db: Awaited<ReturnType<typeof isolate>>,
  app: ReturnType<typeof application>,
  providers: ReturnType<typeof stubMaps>
const code = fresh()

async function guest() {
  const agent = request.agent(app)
  const access = await agent.post('/api/v1/sessions').set('Origin', origin).send({ code }).expect(201)
  function send(
    path: string,
    data: object,
    version?: number,
    method: 'post' | 'patch' | 'delete' = 'post',
    key = randomUUID(),
  ) {
    const r = agent[method]('/api/v1/' + path)
      .set('Origin', origin)
      .set('x-csrf-token', access.body.csrf)
      .set('idempotency-key', key)
    if (version !== undefined) r.set('if-match', '"' + version + '"')
    return r.send(data)
  }
  return {
    send,
    cookie: String(access.headers['set-cookie']?.[0]).split(';')[0]!,
    get: (path: string) => agent.get('/api/v1/' + path),
  }
}
async function prepared(visitor: Awaited<ReturnType<typeof guest>>) {
  const { send } = visitor
  const { journey } = (await send('journeys', { plan }).expect(201)).body
  const selected: Selection = {}
  const body = { journey, plan, selected, reason: 'plan', explicitEdit: true }
  const initial: Draft = (await send('drafts', body).expect(201)).body
  for (const target of ['start', 'end'] as const) {
    const results = await send(
      'places/search',
      { journey, draft: initial.id, selected, target, wide: false },
      initial.version,
    ).expect(200)
    selected[target] = results.body.choices[0]
  }
  const d: Draft = (await send('drafts/' + initial.id, body, initial.version, 'patch').expect(200)).body
  const quote = () =>
    send('drafts/' + d.id + '/quotes', { journey, selected, reason: 'plan' }, d.version)
  const q = (await quote().expect(200)).body
  const confirmation = { journey, draft: d.id, quote: q.id, confirmed: true, saveHistory: false }
  return { d, q, confirmation, quote, journey, body }
}

describe.runIf(!!process.env.TEST_DATABASE_URL)(
  'lost, concurrent and expired state on actual PostgreSQL',
  () => {
    beforeEach(async () => {
      db = await isolate()
      providers = stubMaps()
      config = {
        pool: db.pool,
        secret: fresh(),
        origin,
        codeHash: hash(code),
        vercel: false,
        scope: 'review',
        admissions: true,
        synthetic: true,
        mapEnabled: true,
        expires: Date.now() + 360000,
      }
      app = application(config, providers.maps)
    })
    afterEach(async () => db.close())
    it('isolates verification starts while counting provider calls globally and preserving reviewer capacity', async () => {
      // Keep the real quota path, but pass an in-process Maps stub.
      const validation = { ...config, validation: true, synthetic: false }
      app = application(validation, providers.maps)
      const checker = await guest()
      const before = await checker.get('session').expect(200)
      expect(before.body).toMatchObject({ validation: true, capacity: { left: 50, today: 20 } })
      await prepared(checker)
      expect((await checker.get('session')).body.capacity).toMatchObject({ left: 49, today: 19 })
      expect(
        (await db.pool.query("select count(*) as n from quota_windows where kind='provider'")).rows[0].n,
      ).toBe('3')
      expect(
        (await db.pool.query("select used from admission_budget where scope='review'")).rows[0].used,
      ).toBe(0)
      app = application(config, providers.maps)
      const reviewer = await guest()
      await reviewer.send('journeys', { plan, validation: true }).expect(422)
      expect((await reviewer.get('session')).body).toMatchObject({
        validation: false,
        capacity: { left: 50, today: 20 },
      })
      await reviewer.send('journeys', { plan }).expect(201)
      expect((await db.pool.query('select used from admission_budget order by scope')).rows).toEqual([
        { used: 1 },
        { used: 1 },
      ])
    })
    it('ignores superseded and expired quotes, and refuses a stale tab even when its key is new', async () => {
      const g = await guest()
      const { confirmation, d, q, quote, journey, body } = await prepared(g)
      const newest = (await quote().expect(200)).body
      expect(newest.id).not.toBe(q.id)
      expect((await g.send('trips', confirmation, d.version).expect(422)).body.code).toBe(
        'QUOTE_EXPIRED',
      )
      await db.pool.query("update quotes set expires=now()-interval '1 minute'")
      expect(
        (await g.send('trips', { ...confirmation, quote: newest.id }, d.version).expect(422)).body.code,
      ).toBe('QUOTE_EXPIRED')
      expect((await db.pool.query('select count(*) as n from trips')).rows[0].n).toBe('0')
      const good = { ...confirmation, quote: (await quote().expect(200)).body.id }
      const responses = await Promise.all([
        g.send('trips', good, d.version),
        g.send('trips', good, d.version),
      ])
      expect(responses.map((r) => r.status).sort()).toEqual([201, 404])
      expect((await g.get('history').expect(200)).body.items).toEqual([])
      const path = 'trips/' + journey + '/revisions'
      const changes = await Promise.all([
        g.send(path, { ...body, reason: 'edit' }, 1),
        g.send(path, { ...body, reason: 'edit' }, 1),
      ])
      expect(changes.map((r) => r.status).sort()).toEqual([201, 409])
      expect((await g.get('trips/' + journey)).body.revision).toBe(1)
      const revision = changes.find((r) => r.status === 201)!.body
      await g
        .send('drafts/' + revision.id, { ...body, reason: 'edit' }, revision.version, 'patch')
        .expect(200)
      await g
        .send('drafts/' + revision.id, { ...body, reason: 'edit' }, revision.version, 'patch')
        .expect(412)
      await g.send('drafts/' + revision.id, { ...body, reason: 'edit' }, undefined, 'patch').expect(428)
      await g.send(path, { ...body, reason: 'edit', recoverFrom: randomUUID() }, 1).expect(409)
    })
    it('rejects a draft after its deadline, even if the journey has been extended', async () => {
      const g = await guest()
      const { body, d, quote } = await prepared(g)
      await db.pool.query("update drafts set expires=now()-interval '1 second' where id=$1", [d.id])
      await g.send('drafts/' + d.id, body, d.version, 'patch').expect(404)
      await quote().expect(404)
      const freshDraft = (await g.send('drafts', body).expect(201)).body
      expect(freshDraft.id).not.toBe(d.id)
      expect((await db.pool.query('select count(*) as n from quotes')).rows[0].n).toBe('0')
    })
    it('clears all saved trips, preserves counters and does not retain access after session deletion', async () => {
      const g = await guest()
      await g.send('preferences', { saveHistory: true }, undefined, 'patch').expect(200)
      for (let i = 0; i < 2; i++) {
        const { d, confirmation, journey } = await prepared(g)
        await g.send('trips', { ...confirmation, saveHistory: true }, d.version).expect(201)
        await g.send('trips/' + journey + '/progress', { event: 'finish' }, 1).expect(204)
      }
      const records = (await g.get('history')).body.items
      expect(records).toHaveLength(2)
      expect(records.every((r: { journey: unknown }) => r.journey === null)).toBe(true)
      await g.send('history', { erase: false }, undefined, 'delete').expect(422)
      await g.send('history', { erase: true }, undefined, 'delete').expect(204)
      expect((await g.get('history')).body.items).toEqual([])
      expect(
        (await db.pool.query("select count(*) as n from mutation_receipts where result ? 'plan'"))
          .rows[0].n,
      ).toBe('0')
      await g.send('me', { erase: true }, undefined, 'delete').expect(204)
      await g.get('session').expect(401)
      for (const table of [
        'users',
        'sessions',
        'preferences',
        'journeys',
        'stops',
        'history',
        'mutation_receipts',
      ]) {
        expect((await db.pool.query('select count(*) as n from ' + table)).rows[0].n).toBe('0')
      }
      expect(
        (await db.pool.query("select used from admission_budget where scope='review'")).rows[0].used,
      ).toBe(2)
    })
    it('enforces expiry before cleanup and preserves capacity across restarts and secret rotation', async () => {
      const g = await guest()
      const { journey } = await prepared(g)
      await db.pool.query("update journeys set expires=now()-interval '1 second'")
      await g.send('journeys/' + journey + '/map', {}).expect(404)
      const calls = providers.calls.length
      await tx(db.pool, clean)
      expect((await db.pool.query('select count(*) as n from drafts')).rows[0].n).toBe('0')
      app = application({ ...config, secret: fresh() }, providers.maps)
      await request(app).get('/api/v1/session').set('Cookie', g.cookie).expect(401)
      const h = await guest()
      expect((await h.get('session')).body.capacity.left).toBe(49)
      await db.pool.query("update sessions set expires=now()-interval '1 second'")
      await h.get('history').expect(401)
      expect(providers.calls).toHaveLength(calls)
    })
    it('admits only one of two racing visitors to the last slot and never calls a provider for the loser', async () => {
      const a = await guest(),
        b = await guest()
      await db.pool.query("update admission_budget set used=49 where scope='review'")
      const rs = await Promise.all([a.send('journeys', { plan }), b.send('journeys', { plan })])
      expect(rs.map((r) => r.status).sort()).toEqual([201, 429])
      const loser = rs[0]!.status === 429 ? a : b
      expect(rs.find((r) => r.status === 429)!.body.code).toBe('DEMO_LIMIT_REACHED')
      const j = rs.find((r) => r.status === 201)!.body.journey
      await loser.send('journeys/' + j + '/map', {}).expect(404)
      await loser
        .send('drafts', { journey: j, plan, selected: {}, reason: 'plan', explicitEdit: true })
        .expect(404)
      expect(providers.calls).toEqual([])
      expect(
        (await db.pool.query("select used from admission_budget where scope='review'")).rows[0].used,
      ).toBe(50)
    })

    it('expires a confirmed plan even when an old receipt key is replayed, without granting another start', async () => {
      const g = await guest()
      const { d, confirmation } = await prepared(g)
      const receipt = randomUUID()
      await g.send('trips', confirmation, d.version, 'post', receipt).expect(201)
      await db.pool.query("update journeys set expires=now()-interval '1 second'")
      expect(
        (await g.send('trips', confirmation, d.version, 'post', receipt).expect(409)).body.code,
      ).toBe('RECEIPT_EXPIRED')
      await tx(db.pool, clean)
      expect(
        (await db.pool.query("select count(*) as n from mutation_receipts where result ? 'plan'"))
          .rows[0].n,
      ).toBe('0')
      expect((await g.get('session')).body.capacity.left).toBe(49)
    })
  },
)
