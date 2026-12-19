import { z } from 'zod'
import { type Express, type Request } from 'express'
import { isNearbyEnd } from '../domain/nearby'
import {
  inRegion,
  plan,
  place,
  point,
  slot,
  proposed,
  calculate,
  meets,
  type Candidate,
  type Plan,
  type Place,
  type Trip,
  type Draft,
  type Stop,
  type Selection,
  type Issue,
} from '../domain/trip'
import { tx, type DB } from './db'
import { admit, beforeCall, extend, heavy, own, guard, mark, serial, type Context } from './quota'
import {
  browserSession,
  startCounter,
  claimRead,
  equal,
  mac,
  mutate,
  precondition,
  revision,
  type Config,
  type Res,
} from './security'
import { requireThat } from './fault'
import { tools, type Maps, type Waypoint } from './maps'
import { trace } from './telemetry'
import { near, overLimit } from './scope'
import { checkScope, rejectOffTopic, unrelated } from './abuse'
import { lookup, type Selector } from './knowledge'

const gps = point.refine(inRegion)
const selected = z.partialRecord(slot, place.extend({ seal: z.string().max(128) }))
const getId = (req: Request) => z.uuid().parse(req.params.id)
const idFor = (res: Res, journey: string, recovery = false): Context => ({
  ...browserSession(res),
  journey,
  recovery,
})
const plain = (p: Candidate): Place =>
  place.parse({
    id: p.id,
    name: p.name,
    address: p.address,
    point: p.point,
    parking: p.parking,
    credits: p.credits,
  })
function sign(c: Config, id: Context, stop: Stop, p: Place) {
  return mac(c.secret, id.owner, id.journey, stop.slot, stop.kind, stop.query, p)
}
export function authentic(c: Config, id: Context, stop: Stop, p?: Candidate): p is Candidate {
  return !!p && equal(p.seal, sign(c, id, stop, plain(p)))
}
function position(
  c: Config,
  id: Context,
  s: Stop,
  choices: Selection,
  fix?: z.infer<typeof gps>,
): Waypoint {
  if (s.kind === 'gps') {
    requireThat(fix, 'LOCATION_REQUIRED')
    return { point: fix }
  }
  const v = choices[s.slot]
  requireThat(authentic(c, id, s, v), 'SELECT_PLACE')
  return { id: v.id, point: v.point }
}
export async function getTrip(db: DB, id: Context, lock = false): Promise<Trip> {
  await own(db, id, id.journey, lock)
  const r = (
    await db.query(
      `select * from trips where id=$1 and expires>now() and phase<>'ended' ${lock ? 'for update' : ''}`,
      [id.journey],
    )
  ).rows[0]
  requireThat(r, 'TRIP_EXPIRED', 404, 'new_trip')
  const stops = (
    await db.query(
      `select slot,kind,user_query as query,minutes,parking,quiet,place_id from stops where trip=$1 order by position`,
      [r.id],
    )
  ).rows
  const state = proposed.parse({
    plan: {
      stops: stops.map(({ place_id: _, ...s }) => s),
      deadline: r.deadline === null ? null : Number(r.deadline),
      strict: r.strict,
    },
    ids: Object.fromEntries(stops.filter((s) => s.place_id).map((s) => [s.slot, s.place_id])),
  })
  return {
    ...state,
    id: r.id,
    revision: r.revision,
    phase: r.phase,
    visited: r.visited,
    saveHistory: r.save_history,
    stoppedAt: r.stopped_at?.getTime() ?? null,
  }
}
export async function getDraft(
  db: DB,
  id: Context,
  draft: string,
  version: number,
  lock = false,
): Promise<Draft> {
  await own(db, id, id.journey, lock)
  const row = (
    await db.query(
      `select * from drafts where id=$1 and journey=$2 and expires>now() ${lock ? 'for update' : ''}`,
      [draft, id.journey],
    )
  ).rows[0]
  requireThat(row, 'DRAFT_EXPIRED', 404, 'edit')
  revision(version, row.version)
  return { id: draft, journey: row.journey, version, base: row.base, ...proposed.parse(row.plan) }
}
export function checkAmendment(old: Trip, p: Plan, ids: Draft['ids'], explicit: boolean) {
  const n = old.visited
  requireThat(p.stops.length > n + 1, 'STOP_REQUIRED')
  for (const index of [...Array.from({ length: n + 1 }, (_, i) => i), -1]) {
    const a = old.plan.stops.at(index)!,
      b = p.stops.at(index)!
    requireThat(
      a.query === b.query &&
        a.kind === b.kind &&
        a.slot === b.slot &&
        (!ids[a.slot] || ids[a.slot] === old.ids[a.slot]),
      'NEW_JOURNEY_REQUIRED',
    )
    if (index !== -1) requireThat(JSON.stringify(a) === JSON.stringify(b), 'VISITED_STOP')
  }
  if (!explicit) {
    requireThat(p.deadline === old.plan.deadline && p.strict === old.plan.strict, 'DEADLINE_CHANGED')
    let last = -1
    for (const a of old.plan.stops) {
      const i = p.stops.findIndex((b) => b.slot === a.slot)
      requireThat(i > last && JSON.stringify(p.stops[i]) === JSON.stringify(a), 'CONSTRAINT_CHANGED')
      last = i
    }
  }
}
const submission = z.union([
  z.strictObject({ voice: z.literal(true) }),
  z.strictObject({
    text: z.string().trim().min(1).max(800),
    origin: z.string().trim().min(1).max(160),
    gps: z.boolean(),
  }),
  z.strictObject({ plan }),
])
export const writeBody = z.strictObject({
  journey: z.uuid(),
  plan,
  selected,
  explicitEdit: z.boolean(),
  recoverFrom: z.uuid().optional(),
  reason: z.enum(['plan', 'edit', 'reroute', 'skip', 'refresh']),
})
export type WriteBody = z.infer<typeof writeBody>
export async function writeDraft(
  db: DB,
  c: Config,
  id: Context,
  data: WriteBody,
  previous?: { draft?: string; version: number },
) {
  const { plan: p, selected: choices } = data
  requireThat(
    p.stops.every((s) => !unrelated(s.query)),
    'TRIP_ONLY',
  )
  const ids: Draft['ids'] = {}
  for (const stop of p.stops) {
    const choice = choices[stop.slot]
    if (stop.kind === 'return' || stop.kind === 'gps') requireThat(!choice, 'INVALID_CHOICE')
    if (choice) {
      requireThat(authentic(c, id, stop, choice), 'INVALID_CHOICE')
      ids[stop.slot] = choice.id
    }
  }
  await own(db, id, id.journey, true)
  await db.query('delete from drafts where journey=$1 and expires<=now()', [id.journey])
  const prior = (
    await db.query('select id,base,version,plan from drafts where journey=$1', [id.journey])
  ).rows[0]
  if (previous?.draft) {
    requireThat(prior?.id === previous.draft, 'DRAFT_EXPIRED', 404)
    revision(previous.version, prior.version)
  } else if (prior) {
    // A fresh revision must not silently overwrite an in-progress edit from another tab.
    // Permit manual recovery only if the lost response created this unmodified draft.
    requireThat(data.explicitEdit && data.recoverFrom, 'DRAFT_EXISTS', 409, 'refresh')
    const marker = (
      await db.query(
        'select result from mutation_receipts where owner=$1 and key=$2 and status is null and expires>now()',
        [id.owner, data.recoverFrom],
      )
    ).rows[0]?.result
    requireThat(
      marker?.proposal === prior.id && marker.journey === id.journey && marker.version === prior.version,
      'DRAFT_EXISTS',
      409,
      'refresh',
    )
  }
  let base = 0
  const active = (await db.query('select revision from trips where id=$1', [id.journey])).rows[0]
  if (active) {
    requireThat(previous, 'REVISION_REQUIRED', 428)
    const old = await getTrip(db, id, true)
    base = old.revision
    revision(previous.draft ? prior.base : previous.version, base)
    checkAmendment(old, p, ids, data.explicitEdit)
    if (data.reason === 'reroute' || data.reason === 'refresh')
      requireThat(JSON.stringify(p) === JSON.stringify(old.plan), 'CONSTRAINT_CHANGED')
    for (const s of p.stops) {
      if (
        s.slot === 'start' ||
        s.slot === 'end' ||
        old.plan.stops.slice(0, old.visited + 1).some((x) => x.slot === s.slot)
      ) {
        if (old.ids[s.slot]) ids[s.slot] = old.ids[s.slot]
      }
    }
  } else {
    requireThat(!previous || previous.draft, 'TRIP_EXPIRED', 404)
    if (prior && !data.explicitEdit) {
      const existing = proposed.parse(prior.plan).plan
      requireThat(JSON.stringify(p) === JSON.stringify(existing), 'CONFIRM_EDIT')
    }
  }
  requireThat(p.deadline === null || p.deadline < Date.now() + 86400000 * 8, 'CHECK_DEADLINE')
  await extend(db, id, id.journey, !!active)
  if (prior) await db.query('delete from quotes where draft=$1', [prior.id])
  const { rows } = await db.query(
    `insert into drafts(journey,base,plan,expires) values($1,$2,$3,now()+interval '30 minutes')
 on conflict(journey) do update set plan=excluded.plan,base=excluded.base,version=drafts.version+1,expires=excluded.expires returning id,version`,
    [id.journey, base, { plan: p, ids }],
  )
  return {
    id: rows[0].id,
    journey: id.journey,
    version: rows[0].version,
    base,
    plan: p,
    ids,
  } satisfies Draft
}

// Replaced or discarded trip data must disappear without making old mutation keys reusable.
// Minimal admission receipts only hold an opaque journey ID and survive for replay safety.
async function discardReceipts(db: DB, id: Context) {
  await db.query(
    `update mutation_receipts set result=null,status=null
 where owner=$1 and result ? 'plan' and (result->>'journey'=$2 or result->>'id'=$2)`,
    [id.owner, id.journey],
  )
}
export type ParkingProof = (place: Place) => Promise<boolean>
export function journeys(app: Express, c: Config, maps: Maps, parking: ParkingProof, ai?: Selector) {
  const root = '/api/v1'
  app.post(root + '/journeys', async (req, res: Res) => {
    const request = submission.parse(req.body)
    const id = browserSession(res)
    if ('voice' in request) requireThat(c.voiceEnabled && c.aiEnabled, 'VOICE_UNAVAILABLE', 503)
    if (!('plan' in request)) await checkScope(c.pool, id)
    const blocked =
      'text' in request
        ? unrelated(request.text) || unrelated(request.origin)
        : 'plan' in request && request.plan.stops.some((s) => unrelated(s.query))
    if (blocked) await rejectOffTopic(c.pool, id)
    if ('text' in request) requireThat(!overLimit(request.text), 'STOP_LIMIT')
    await mutate(c, req, res, async (db) => ({
      status: 201,
      body: {
        journey: await admit(
          db,
          { ...id, scope: startCounter(c) },
          c.admissions && c.mapEnabled && Date.now() < c.expires,
        ),
      },
    }))
  })
  app.post(root + '/journeys/:id/map', async (req, res: Res) => {
    const id = idFor(res, getId(req))
    await claimRead(c, req, res)
    requireThat(c.mapEnabled && Date.now() < c.expires, 'MAP_DISABLED', 503)
    if (c.synthetic) {
      await tx(c.pool, (db) => own(db, id, id.journey))
      return res.json({ source: 'Test fixture' })
    }
    requireThat(c.browserKey && c.mapId && maps.label === 'Google Maps', 'MAP_DISABLED', 503)
    await tx(c.pool, (db) => beforeCall(db, id, 'browser'))
    return res.json({ source: maps.label, key: c.browserKey, mapId: c.mapId })
  })
  async function write(req: Request, res: Res) {
    const body = writeBody.parse(req.body)
    const id = idFor(res, body.journey)
    const previous = req.params.id
      ? { version: precondition(req), draft: req.method === 'PATCH' ? getId(req) : undefined }
      : undefined
    if (req.method === 'POST' && req.params.id)
      requireThat(getId(req) === body.journey, 'TRIP_EXPIRED', 404)
    await mutate(c, req, res, async (db) => ({
      status: previous?.draft ? 200 : 201,
      body: await writeDraft(db, c, id, body, previous),
    }))
  }
  app.post(root + '/drafts', write)
  app.patch(root + '/drafts/:id', write)
  app.post(root + '/trips/:id/revisions', write)
  app.delete(root + '/drafts/:id', async (req, res: Res) => {
    const id = idFor(res, z.uuid().parse(req.body?.journey))
    await mutate(c, req, res, async (db) => {
      const d = await getDraft(db, id, getId(req), precondition(req), true)
      await db.query('delete from drafts where id=$1', [d.id])
      if (!d.base)
        await db.query('update journeys set ended=true,expires=now() where id=$1', [id.journey])
      await discardReceipts(db, id)
      return { status: 204, body: null }
    })
  })
  app.post(root + '/drafts/:id/origin', async (req, res: Res) => {
    const { journey, fix } = z.strictObject({ journey: z.uuid(), fix: gps }).parse(req.body)
    const id = idFor(res, journey)
    await claimRead(c, req, res)
    await tx(c.pool, async (db) => {
      await serial(db)
      const d = await getDraft(db, id, getId(req), precondition(req))
      requireThat(d.plan.stops[0]?.kind === 'gps' && d.base === 0, 'INVALID_TARGET')
      await guard(db, [['origin-label', journey, 1, 86400]], 'MAP_LIMIT')
      await mark(db, 'origin-label', journey)
    })
    const address = await tools(c, maps, id).reverse(fix)
    res.json({ address })
  })
  app.post(root + '/places/search', async (req, res: Res) => {
    const b = z
      .strictObject({
        journey: z.uuid(),
        draft: z.uuid(),
        target: slot,
        selected,
        fix: gps.optional(),
        wide: z.boolean(),
      })
      .parse(req.body)
    const id = idFor(res, b.journey)
    const d = await tx(c.pool, (db) => getDraft(db, id, b.draft, precondition(req)))
    const s = d.plan.stops.find((s) => s.slot === b.target)
    requireThat(s && s.kind !== 'gps' && s.kind !== 'return', 'INVALID_TARGET')
    requireThat(!unrelated(s.query), 'TRIP_ONLY')
    await claimRead(c, req, res)
    const choices = await heavy(c.pool, id, 'lookup', async () => {
      const t = tools(c, maps, id)
      let line: string | undefined, anchor: Waypoint | undefined
      if (isNearbyEnd(s) || ['fuel', 'coffee', 'pharmacy'].includes(s.kind)) {
        const after = d.plan.stops
          .slice(0, d.plan.stops.indexOf(s))
          .reverse()
          .find((a) => a.kind === 'gps' || b.selected[a.slot])!
        requireThat(after, 'SELECT_ORIGIN')
        anchor = position(c, id, after, b.selected, b.fix)
        const last = d.plan.stops.at(-1)!
        // A loop has no forward corridor when both endpoints coincide. Use the
        // preceding stop as the proximity anchor instead of routing to itself.
        if (!b.wide && s.slot !== 'end' && last.kind !== 'return' && !near.test(s.query)) {
          const end = position(c, id, last, b.selected)
          line = (await t.route([anchor, end])).encoded
        }
      }
      const results = await t.find({
        stop: s,
        wide: b.wide,
        line,
        anchor: anchor?.point,
        knownId: b.wide && isNearbyEnd(s) && !d.base ? undefined : d.ids[s.slot],
      })
      const previous = d.plan.stops[d.plan.stops.indexOf(s) - 1]
      return results
        .filter((p) => !isNearbyEnd(s) || !previous || p.id !== b.selected[previous.slot]?.id)
        .map((p) => ({ ...p, seal: sign(c, id, s, p) }))
    })
    res.json({ choices, version: d.version, target: s.slot })
  })
  app.post([root + '/drafts/:id/arrival', root + '/trips/:id/arrival'], async (req, res: Res) => {
    const b = z
      .strictObject({
        journey: z.uuid(),
        choice: place.extend({ seal: z.string().max(128) }),
        target: slot,
        question: z.string().trim().min(1).max(240),
        manual: z.boolean(),
      })
      .parse(req.body)
    const id = idFor(res, b.journey)
    const data = await tx(c.pool, async (db) => {
      if (req.path.includes('/drafts/')) return getDraft(db, id, getId(req), precondition(req))
      requireThat(getId(req) === b.journey, 'NOT_FOUND', 404)
      const t = await getTrip(db, id)
      revision(precondition(req), t.revision)
      return t
    })
    await checkScope(c.pool, id)
    const offTopic = unrelated(b.question)
    if (offTopic) await rejectOffTopic(c.pool, id)
    const stop = data.plan.stops.find((s) => s.slot === b.target)
    requireThat(
      stop && authentic(c, id, stop, b.choice) && data.ids[b.target] === b.choice.id,
      'INVALID_CHOICE',
    )
    await claimRead(c, req, res)
    const result = await heavy(c.pool, id, b.manual ? 'lookup' : 'ai', () =>
      lookup(c.pool, b.choice, b.question, id, b.manual ? undefined : ai),
    )
    res.json(result)
  })
  app.post(root + '/drafts/:id/quotes', async (req, res: Res) => {
    const b = z
      .strictObject({
        journey: z.uuid(),
        selected,
        fix: gps.optional(),
        home: gps.optional(),
        reason: z.enum(['plan', 'edit', 'reroute', 'skip', 'refresh']),
      })
      .parse(req.body)
    const id = idFor(res, b.journey)
    const d = await tx(c.pool, (db) => getDraft(db, id, getId(req), precondition(req)))
    const old = d.base ? await tx(c.pool, (db) => getTrip(db, id)) : null
    revision(d.base, old?.revision ?? 0)
    const visited = old?.visited ?? 0
    if (old && ['reroute', 'refresh'].includes(b.reason)) {
      requireThat(
        JSON.stringify(d.plan) === JSON.stringify(old.plan) &&
          d.plan.stops.every((s) => d.ids[s.slot] === old.ids[s.slot]),
        'CONSTRAINT_CHANGED',
      )
      id.recovery = true
    }
    const stops = d.plan.stops.slice(visited)
    const start = d.plan.stops[0]!
    const home = old ? b.home : b.fix
    let returnSeal: string | null = null
    if (d.plan.stops.at(-1)!.kind === 'return' && start.kind === 'gps') {
      requireThat(home, 'LOCATION_REQUIRED')
      returnSeal = mac(c.secret, 'round-trip', id.owner, id.journey, home)
      if (old) {
        const saved = (
          await c.pool.query('select return_seal from trips where id=$1 and revision=$2', [
            id.journey,
            old.revision,
          ])
        ).rows[0]
        requireThat(saved?.return_seal && equal(saved.return_seal, returnSeal), 'START_CHANGED')
      }
    }
    const points = stops.map((s, i) => {
      if (s.kind === 'return') {
        const ref = position(c, id, start, b.selected, home)
        requireThat(ref.id === d.ids.start, 'STALE_SELECTION')
        return ref
      }
      if (i === 0 && b.fix && old) return { point: b.fix }
      const ref = position(c, id, s, b.selected, b.fix)
      requireThat(ref.id === d.ids[s.slot], 'STALE_SELECTION')
      return ref
    })
    for (const [i, p] of points.entries())
      if (i > 0 && p.id) requireThat(p.id !== points[i - 1]!.id, 'REPEATED_PLACE')
    await claimRead(c, req, res)
    const { drive } = await heavy(c.pool, id, 'quote', async () => tools(c, maps, id).route(points))
    const issues: Issue[] = []
    for (const s of stops.slice(1)) {
      const v = b.selected[s.slot]!
      if (s.parking === 'required' && v.parking !== true && (v.parking === false || !(await parking(v))))
        issues.push({ slot: s.slot, reason: 'parking' })
      if (s.quiet === 'required') issues.push({ slot: s.slot, reason: 'quiet' })
    }
    const created = Date.now(),
      expires = created + 300000
    const timing = calculate(d.plan, drive, created, visited, old?.stoppedAt)
    if (!timing.feasible) issues.push({ slot: 'end', reason: 'deadline' })
    const quote = await tx(c.pool, async (db) => {
      await getDraft(db, id, d.id, d.version, true)
      if (old) revision(old.revision, (await getTrip(db, id, true)).revision)
      const { rows } = await db.query(
        `insert into quotes(draft,version,expires,duration_ms,issues,return_seal) values ($1,$2,$3,$4,$5,$6)
 on conflict(draft) do update set id=gen_random_uuid(),version=excluded.version,expires=excluded.expires,duration_ms=excluded.duration_ms,issues=excluded.issues,return_seal=excluded.return_seal returning id`,
        [
          d.id,
          d.version,
          new Date(expires),
          timing.arrival - created,
          JSON.stringify(issues),
          returnSeal,
        ],
      )
      return rows[0].id as string
    })
    res.json({ id: quote, drive, created, expires, timing, issues })
  })
  async function confirm(req: Request, res: Res) {
    const b = z
      .strictObject({
        journey: z.uuid(),
        draft: z.uuid(),
        quote: z.uuid(),
        confirmed: z.literal(true),
        saveHistory: z.boolean(),
      })
      .parse(req.body)
    const id = idFor(res, b.journey)
    const t0 = performance.now()
    await mutate(c, req, res, async (db) => {
      const d = await getDraft(db, id, b.draft, precondition(req), true)
      requireThat(d.base ? getId(req) === b.journey : !req.params.id, 'WRONG_CONFIRMATION')
      const old = d.base ? await getTrip(db, id, true) : null
      revision(d.base, old?.revision ?? 0)
      const q = (
        await db.query(
          'select * from quotes where draft=$1 and id=$2 and version=$3 and expires>now() for update',
          [b.draft, b.quote, d.version],
        )
      ).rows[0]
      requireThat(q, 'QUOTE_EXPIRED', 422, 'requote')
      requireThat(q.issues.length === 0, 'UNRESOLVED_REQUIREMENT')
      requireThat(
        meets(d.plan.deadline, d.plan.strict, Date.now() + Number(q.duration_ms)),
        'DEADLINE_MISSED',
        422,
        'requote',
      )
      await extend(db, id, b.journey, true)
      await db.query(
        `insert into trips(id,revision,expires,phase,deadline,strict,save_history,return_seal) values($1,1,now()+interval '2 hours','active',$2,$3,$4,$5)
 on conflict(id) do update set revision=trips.revision+1,deadline=excluded.deadline,strict=excluded.strict,save_history=excluded.save_history,return_seal=excluded.return_seal`,
        [id.journey, d.plan.deadline, d.plan.strict, b.saveHistory, q.return_seal],
      )
      await db.query('delete from stops where trip=$1', [id.journey])
      for (const [i, s] of d.plan.stops.entries()) {
        requireThat(s.kind === 'gps' || s.kind === 'return' || d.ids[s.slot], 'SELECT_PLACE')
        await db.query(
          'insert into stops(trip,position,slot,kind,place_id,user_query,minutes,parking,quiet) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [id.journey, i, s.slot, s.kind, d.ids[s.slot] ?? null, s.query, s.minutes, s.parking, s.quiet],
        )
      }
      if (b.saveHistory) {
        await db.query(
          `insert into history(owner,journey,itinerary,expires) values($1,$2,$3,least(now()+interval '7 days',(select expires from users where id=$1)))
 on conflict(journey) do update set itinerary=excluded.itinerary,saved=now()`,
          [id.owner, id.journey, { stops: d.plan.stops, ids: d.ids }],
        )
      } else await db.query('delete from history where journey=$1', [id.journey])
      await db.query('delete from drafts where id=$1', [b.draft])
      await discardReceipts(db, id)
      return { status: old ? 200 : 201, body: await getTrip(db, id) }
    })
    await trace(c.pool, { stage: 'confirm', outcome: 'ok', elapsed: performance.now() - t0 }).catch(
      () => {},
    )
  }
  app.post(root + '/trips', confirm)
  app.post(root + '/trips/:id/confirmations', confirm)
  app.get(root + '/trips/:id', async (req, res: Res) => {
    res.json(await tx(c.pool, (db) => getTrip(db, idFor(res, getId(req)))))
  })
  app.post(root + '/trips/:id/progress', async (req, res: Res) => {
    const id = idFor(res, getId(req))
    const { event } = z.strictObject({ event: z.enum(['arrive', 'depart', 'finish']) }).parse(req.body)
    await mutate(c, req, res, async (db) => {
      const t = await getTrip(db, id, true)
      revision(precondition(req), t.revision)
      await db.query('delete from drafts where journey=$1', [id.journey])
      if (event === 'finish') {
        await discardReceipts(db, id)
        await db.query('delete from journeys where id=$1', [id.journey])
        return { status: 204, body: null }
      }
      requireThat(
        event === 'arrive'
          ? t.phase === 'active' && t.visited < t.plan.stops.length - 2
          : t.phase === 'stopped',
        'ILLEGAL_PROGRESS',
      )
      await extend(db, id, id.journey, true)
      await db.query(
        `update trips set revision=revision+1,visited=visited+$2,phase=$3,stopped_at=case when $3='stopped' then now() else null end where id=$1`,
        [id.journey, event === 'arrive' ? 1 : 0, event === 'arrive' ? 'stopped' : 'active'],
      )
      return { status: 200, body: await getTrip(db, id) }
    })
  })
  app.get(root + '/history', async (_req, res: Res) => {
    const { rows } = await c.pool.query(
      "select id,journey,saved,itinerary->'stops' as stops from history where owner=$1 and expires>now() order by saved desc limit 50",
      [browserSession(res).owner],
    )
    res.json({ items: rows })
  })
  app.get(root + '/history/:id', async (req, res: Res) => {
    const { rows } = await c.pool.query(
      "select id,journey,saved,itinerary->'stops' as stops from history where owner=$1 and id=$2 and expires>now()",
      [browserSession(res).owner, getId(req)],
    )
    requireThat(rows[0], 'NOT_FOUND', 404)
    res.json(rows[0])
  })
  app.delete([root + '/history', root + '/history/:id'], async (req, res: Res) => {
    requireThat(req.body?.erase === true, 'CONFIRM_REQUIRED')
    const { owner } = browserSession(res)
    await mutate(c, req, res, async (db) => {
      const { rows } = await db.query(
        'delete from history where owner=$1 and ($2::uuid is null or id=$2) returning journey',
        [owner, req.params.id ? getId(req) : null],
      )
      if (req.params.id) requireThat(rows.length, 'NOT_FOUND', 404)
      await db.query('update trips set save_history=false where id=any($1::uuid[])', [
        rows.map((r) => r.journey),
      ])
      await db.query(
        "update mutation_receipts set status=null,result=null where owner=$1 and result ? 'saveHistory' and (result->>'id')=any($2::text[])",
        [owner, rows.map((r) => r.journey)],
      )
      return { status: 204, body: null }
    })
  })
}
