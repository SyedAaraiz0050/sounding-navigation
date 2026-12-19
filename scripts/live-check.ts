/**
 * Explicit local server integration. Real providers, public landmarks, no map JS.
 * Never print HTTP bodies, URLs, environment values or Google content.
 */
import request from 'supertest'
import { randomUUID } from 'node:crypto'
import { poolFor } from '../server/db'
import { application } from '../server/app'
import { liveAgent } from '../server/agent'
import { googleMaps } from '../server/maps'
import { fresh, hash, type Config } from '../server/security'
import { Fault, requireThat } from '../server/fault'
import { exactVenue } from '../server/knowledge'
import type { Answer, Candidate, Draft, Quote, Selection, Slot, Trip } from '../domain/trip'
import { expiry } from '../server/money'
import benchmark from '../evaluation/reports/benchmark.json' with { type: 'json' }

const env = process.env
requireThat(
  !env.CI &&
    !env.VERCEL &&
    env.PERMIT_DEVELOPMENT === 'yes' &&
    env.ALLOW_LIVE_CHECK === 'yes' &&
    env.MAPS_DEMO_VERIFIED === 'true' &&
    env.GOOGLE_MAPS_SERVER_KEY,
  'LIVE_CHECK_DISABLED',
)
requireThat(
  env.PLANNER_MODEL === benchmark.winner && env.APPROVED_PROMPT_HASH === benchmark.promptHash,
  'WRONG_CONFIGURATION',
)
requireThat(
  env.DATABASE_URL && ['127.0.0.1', 'localhost'].includes(new URL(env.DATABASE_URL).hostname),
  'LOCAL_ONLY',
)
const pool = poolFor(env.DATABASE_URL)
const code = fresh()
const cfg: Config = {
  pool,
  secret: fresh(),
  codeHash: hash(code),
  origin: 'http://127.0.0.1:5173',
  scope: 'development',
  vercel: false,
  admissions: true,
  aiEnabled: true,
  mapEnabled: true,
  expires: expiry,
}
const ai = liveAgent(cfg)
requireThat(ai, 'AI_DISABLED')
const agent = request.agent(application(cfg, googleMaps(env.GOOGLE_MAPS_SERVER_KEY), undefined, ai))
let csrf = ''
let step = 'start'
async function call<T>(
  name: string,
  method: 'post' | 'get' | 'patch' | 'delete',
  path: string,
  body?: object,
  version?: number,
): Promise<T> {
  step = name
  const st = performance.now()
  const r = agent[method]('/api/v1/' + path)
    .set('origin', cfg.origin)
    .set('X-CSRF-Token', csrf)
    .set('Idempotency-Key', randomUUID())
  if (version !== undefined) r.set('If-Match', '"' + version + '"')
  const result = await (body ? r.send(body) : r)
  console.log(name, result.status, Math.round(performance.now() - st), 'ms')
  if (!result.ok)
    throw new Fault(/^[A-Z_]{3,64}$/.test(result.body?.code) ? result.body.code : 'REJECTED')
  return result.body
}
try {
  const settled = await pool.query(
    'select count(*)::int as completed from trials where run=$1 and outcome is not null',
    [benchmark.runId],
  )
  requireThat(settled.rows[0].completed === 360, 'MISSING_LEDGER')
  const text =
    'Take me to the mall and stop for gas. I need accessible parking at the mall. Which entrance is near a lift? Arrive in 90 minutes.'
  csrf = (await call<{ csrf: string }>('Unlock', 'post', 'sessions', { code })).csrf
  const origin = 'The Rooms'
  const { journey } = await call<{ journey: string }>('Start', 'post', 'journeys', {
    text,
    origin,
    gps: false,
  })
  const selected: Selection = {}
  const propose = async (text: string, version?: number) => {
    const r = await call<{ draft?: Draft; clarify?: string }>(
      version ? 'Amend' : 'Propose',
      'post',
      'interpret',
      { text, origin, gps: false, selected, journey, amend: !!version },
      version,
    )
    requireThat(r.draft && (version || r.clarify), 'EXPECTED_PROPOSAL')
    return r.draft
  }
  let d = await propose(text)
  const deadline = d.plan.deadline
  requireThat(
    deadline && d.plan.stops.at(-1)?.parking === 'required' && d.plan.stops[1]?.kind === 'fuel',
    'HARD_CONSTRAINT',
  )
  async function select(slot: Slot, venue?: string) {
    const { choices } = await call<{ choices: Candidate[] }>(
      'Resolve ' + slot,
      'post',
      'places/search',
      { journey, draft: d.id, selected, target: slot, wide: false },
      d.version,
    )
    const pick = venue ? choices.find((p) => exactVenue(p) === venue) : choices[0]
    requireThat(pick, 'MISSING_CHOICE')
    selected[slot] = pick
    d = await call<Draft>(
      'Choose ' + slot,
      'patch',
      'drafts/' + d.id,
      { journey, plan: d.plan, selected, explicitEdit: true, reason: d.base ? 'edit' : 'plan' },
      d.version,
    )
  }
  async function quote() {
    const q = await call<Quote>(
      'Quote',
      'post',
      'drafts/' + d.id + '/quotes',
      { journey, selected, reason: d.base ? 'edit' : 'plan' },
      d.version,
    )
    requireThat(
      q.drive.legs.length === d.plan.stops.length - 1 &&
        q.timing.feasible &&
        q.issues.length === 0 &&
        q.timing.atStops > 0,
      'QUOTE_CHECK',
    )
    console.log('Validated legs', q.drive.legs.length, 'fallback', q.drive.fallback)
    return q
  }
  async function confirm(q: Quote) {
    return call<Trip>(
      'Confirm',
      'post',
      d.base ? 'trips/' + journey + '/confirmations' : 'trips',
      { journey, draft: d.id, quote: q.id, confirmed: true, saveHistory: true },
      d.version,
    )
  }
  await select('start', 'rooms')
  await select('end', 'avalon')
  await select(d.plan.stops[1]!.slot)
  const first = await quote()
  const itinerary = await confirm(first)
  requireThat(itinerary.revision === 1 && itinerary.plan.deadline === deadline, 'INITIAL_STATE')
  async function ask(target: Slot, question: string, ids: string[], reason: string | null = null) {
    const a = await call<Answer>(
      'Arrival ' + target,
      'post',
      'trips/' + journey + '/arrival',
      { journey, target, choice: selected[target], question, manual: false },
      1,
    )
    console.log(
      'Guidance',
      a.method,
      a.claims.map((x) => x.id),
      a.reason,
    )
    requireThat(
      a.claims.length === ids.length && a.claims.every((c) => ids.includes(c.id)) && a.reason === reason,
      'EVIDENCE_CHECK',
    )
  }
  await ask('end', 'Nearest lift?', ['av-lift'])
  await ask('end', 'Lift from the parkade?', ['av-parkade-lift'])
  await ask('end', 'Any accessible spaces free right now?', ['av-parking'], 'occupancy')
  await ask('start', 'Accessible parking?', ['tr-front', 'tr-side'])
  d = await propose('Add a pharmacy after the gas station and keep my deadline.', 1)
  requireThat(
    d.plan.deadline === deadline &&
      d.plan.stops[2]?.kind === 'pharmacy' &&
      d.plan.stops[1]?.kind === 'fuel' &&
      d.plan.stops.at(-1)?.parking === 'required',
    'AMENDMENT_LOST_CONSTRAINT',
  )
  await select(d.plan.stops[2]!.slot)
  const changed = await quote()
  const before = await call<Trip>('Prior intact', 'get', 'trips/' + journey)
  requireThat(before.revision === 1 && before.plan.stops.length === 3, 'EARLY_COMMIT')
  const active = await confirm(changed)
  requireThat(
    active.revision === 2 && active.plan.deadline === deadline && active.plan.stops.length === 4,
    'INVALID_REVISION',
  )
  await call('End', 'post', 'trips/' + journey + '/progress', { event: 'finish' }, 2)
  const history = async () => call<{ items: unknown[] }>('List history', 'get', 'history')
  requireThat((await history()).items.length === 1, 'HISTORY')
  await call('Delete history', 'delete', 'history', { erase: true })
  requireThat(!(await history()).items.length, 'ERASURE')
  console.log('LIVE_SERVER_CHECK_PASS')
} catch (e) {
  console.log('Stopped at', step, e instanceof Fault ? e.code : 'CHECK_FAILED')
  process.exitCode = 1
} finally {
  if (csrf)
    await call('Erase owner', 'delete', 'me', { erase: true }).catch(() => {
      process.exitCode = 1
    })
  console.table((await pool.query('select bucket,held,settled from budgets order by bucket')).rows)
  console.table(
    (
      await pool.query(
        "select scope,count(*)::int as used from quota_windows where kind='provider' and happened>now()-interval '24 hours' group by scope",
      )
    ).rows,
  )
  await pool.end()
}
