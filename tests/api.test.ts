import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import { application } from '../server/app'
import { fresh, hash } from '../server/security'
import { randomUUID } from 'node:crypto'
import { isolate } from './cluster'
import { stubMaps } from './fixtures'
import { inputStop, type Selection, type Plan, type Draft } from '../domain/trip'
const origin = 'http://127.0.0.1:5173'
const code = fresh()
const options = { emptyOnce: true, badLeg: false }
const { maps, calls } = stubMaps(options)
let cluster: Awaited<ReturnType<typeof isolate>>, app: ReturnType<typeof application>
it('rejects an alternate deployment host even with a forged canonical Origin before touching the database', async () => {
  const domain = 'review.example'
  const isolated = application(
    {
      pool: null!,
      secret: fresh(),
      codeHash: hash(fresh()),
      origin: 'https://' + domain,
      scope: 'review',
      vercel: true,
      admissions: false,
      mapEnabled: false,
      expires: 0,
    },
    maps,
  )
  const bad = await request(isolated)
    .post('/api/v1/sessions')
    .set('Host', 'old.example')
    .set('Origin', 'https://' + domain)
    .send({ code })
    .expect(403)
  expect(bad.body.code).toBe('HOST_DENIED')
  await request(isolated).get('/api/v1/evaluation').set('Host', domain).expect(401)
})
function session() {
  const agent = request.agent(app)
  let csrf = ''
  async function login() {
    const r = await agent.post('/api/v1/sessions').set('Origin', origin).send({ code }).expect(201)
    csrf = r.body.csrf
    expect(r.headers['set-cookie']?.[0]).toContain('HttpOnly')
  }
  function api(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body: object = {},
    version?: number,
    key = randomUUID(),
  ) {
    const r = agent[method]('/api/v1/' + path)
      .set('Origin', origin)
      .set('x-csrf-token', csrf)
      .set('idempotency-key', key)
    if (version !== undefined) r.set('If-Match', '"' + version + '"')
    return method === 'get' ? r : r.send(body)
  }
  return { agent, api, login }
}
describe.runIf(!!process.env.TEST_DATABASE_URL)(
  'Express, actual PostgreSQL and synthetic providers',
  () => {
    beforeAll(async () => {
      cluster = await isolate()
      app = application(
        {
          pool: cluster.pool,
          secret: fresh(),
          codeHash: hash(code),
          origin,
          vercel: false,
          scope: 'development',
          admissions: true,
          mapEnabled: true,
          expires: Date.now() + 999999,
        },
        maps,
      )
    })
    afterAll(async () => {
      await cluster.close()
    })
    it('blocks anonymous, forged, malformed and oversized requests before lookup', async () => {
      const { agent, api, login } = session()
      await api('post', 'journeys', { text: 'hi' }).expect(401)
      await agent
        .post('/api/v1/sessions')
        .set('Origin', 'https://example.org')
        .send({ code })
        .expect(403)
      await login()
      await agent.post('/api/v1/journeys').set('Origin', origin).send({}).expect(403)
      await api('post', 'journeys', { text: 'x'.repeat(17000) }).expect(413)
      await api('post', 'journeys', { text: '', origin: '', gps: false }).expect(422)
      await api('post', 'journeys', { text: 'valid', origin: '   ', gps: false }).expect(422)
      expect(calls).toHaveLength(0)
    })
    it('selects only authorized places, recovers once, confirms exactly once and erases history', async () => {
      const { api, login } = session()
      await login()
      const other = session()
      await other.login()
      const plan: Plan = {
        stops: [inputStop('start', 'museum'), inputStop('s1', 'gas', 'fuel'), inputStop('end', 'mall')],
        deadline: Date.now() + 7200000,
        strict: true,
      }
      const key = randomUUID()
      const result = await Promise.all([
        api('post', 'journeys', { plan }, undefined, key),
        api('post', 'journeys', { plan }, undefined, key),
      ])
      const journey = result[0]!.body.journey
      expect(journey).toBeTruthy()
      expect(result[1]!.body.journey).toBe(journey)
      await api(
        'post',
        'journeys',
        { text: 'changed', origin: 'museum', gps: false },
        undefined,
        key,
      ).expect(409)
      const selected: Selection = {}
      const payload = () => ({ journey, selected, plan, explicitEdit: true, reason: 'plan' })
      let d: Draft = (await api('post', 'drafts', payload()).expect(201)).body
      const lookup = (target: string, wide = false) =>
        api('post', 'places/search', { journey, draft: d.id, selected, target, wide }, d.version)
      for (const k of ['start', 'end', 's1'] as const) {
        const r = await lookup(k).expect(200)
        if (k === 's1') {
          expect(r.body.choices).toHaveLength(0)
          selected.s1 = (await lookup(k, true).expect(200)).body.choices[0]
        } else selected[k] = r.body.choices[0]
      }
      const save = () => api('patch', 'drafts/' + d.id, payload(), d.version)
      selected.s1!.parking = true
      await save().expect(422)
      selected.s1!.parking = null
      d = (await save().expect(200)).body
      const quote = () =>
        api('post', 'drafts/' + d.id + '/quotes', { journey, selected, reason: 'plan' }, d.version)
      options.badLeg = true
      await quote().expect(502)
      options.badLeg = false
      const q = (await quote().expect(200)).body
      expect(q.drive.legs).toHaveLength(2)
      const confirm = { journey, draft: d.id, quote: q.id, confirmed: true, saveHistory: true }
      await other.api('post', 'trips', confirm, d.version).expect(404)
      await api('post', 'trips', { ...confirm, confirmed: false }, d.version).expect(422)
      const commitKey = randomUUID()
      const saved = await Promise.all([
        api('post', 'trips', confirm, d.version, commitKey),
        api('post', 'trips', confirm, d.version, commitKey),
      ])
      expect(saved.map((r) => r.status)).toEqual([201, 201])
      expect(saved[0]!.body).toEqual(saved[1]!.body)
      expect((await api('post', 'journeys', { plan }, undefined, key).expect(201)).body.journey).toBe(
        journey,
      )
      const active = 'trips/' + journey
      await other.api('get', active).expect(404)
      expect((await other.api('get', 'history')).body.items).toHaveLength(0)
      await api('post', active + '/revisions', payload(), 0).expect(412)
      plan.stops.splice(2, 0, inputStop('s2', 'pharmacy', 'pharmacy'))
      const change = await api(
        'post',
        active + '/revisions',
        { ...payload(), reason: 'edit' },
        1,
      ).expect(201)
      await api('delete', 'drafts/' + change.body.id, { journey }, change.body.version).expect(204)
      expect((await api('get', active)).body.plan.stops).toHaveLength(3)
      const h = (await api('get', 'history')).body.items
      expect(h).toHaveLength(1)
      await other.api('delete', 'history/' + h[0].id, { erase: true }).expect(404)
      await api('delete', 'history/' + h[0].id, { erase: true }).expect(204)
      expect((await api('get', 'history')).body.items).toEqual([])
      await api('delete', 'me', { erase: true }).expect(204)
      await api('get', active).expect(401)
      expect((await cluster.pool.query('select * from trips')).rowCount).toBe(0)
      expect(
        (await cluster.pool.query("select used from admission_budget where scope='development'")).rows[0]
          .used,
      ).toBe(1)
    })
    it('shows only the measured release to an unlocked visitor at zero trip and provider cost', async () => {
      const { api, login } = session()
      const before = calls.length
      await api('get', 'evaluation').expect(401)
      await login()
      const a = await api('get', 'evaluation').expect(200)
      expect(a.body.winner).toBe('gpt-6.2-sol')
      expect(a.body.comparisons.map((m: { success: number }) => m.success)).toEqual([70, 90, 90, 87])
      expect(a.body.offline.steps.map((s: { outcome: string }) => s.outcome)).toEqual([
        'empty',
        'approved',
        'candidates',
      ])
      expect(JSON.stringify(a.body)).not.toMatch(
        /"csrf"|"owner"|"user_query"|"access_code"|"place_id"|"lat"|"lng"/,
      )
      const report = await api('get', 'evaluation/report').expect(200)
      expect(report.headers['content-disposition']).toContain('attachment')
      expect(calls).toHaveLength(before)
      expect(
        (await cluster.pool.query("select used from admission_budget where scope='development'")).rows[0]
          .used,
      ).toBe(1)
    })
    it('cannot spoof the network to bypass attempt throttling', async () => {
      for (let i = 0; i < 6; i++)
        await request(app)
          .post('/api/v1/sessions')
          .set('origin', origin)
          .set('X-Forwarded-For', '10.0.0.' + i)
          .send({ code: 'wrong' })
          .expect(i < 5 ? 401 : 429)
    })
  },
)
