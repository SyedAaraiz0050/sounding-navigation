import { useState, useRef, useEffect } from 'react'
import {
  ArrowRight,
  BookOpen,
  CarFront,
  Check,
  ExternalLink,
  MapPin,
  RefreshCw,
  Route,
  TriangleAlert,
} from 'lucide-react'
import { routePoint } from '../domain/local-places'
import {
  metres,
  clock,
  readableMinutes,
  calculate,
  type Answer,
  type Candidate,
  type Drive,
  type Draft,
  type Plan,
  type Quote,
  type Selection,
  type Slot,
  type Trip,
} from '../domain/trip'
import { api, explain } from './api'
import { accuracyText, type StartEstimate } from './location'

export function Credits({ p, live }: { p?: Candidate; live: boolean }) {
  return live ? (
    <small className="provider">
      Google Maps
      {p?.credits.map((c, i) =>
        c.uri ? (
          <a key={i} target="_blank" rel="noreferrer" href={c.uri}>
            {' '}
            · {c.provider}
          </a>
        ) : (
          <span key={i}> · {c.provider}</span>
        ),
      )}
    </small>
  ) : null
}
export function RouteList({
  p,
  selected,
  visited = 0,
  arrivals,
  legs,
  roadLegs,
  change,
  focus,
  live,
  estimate,
}: {
  p: Plan
  selected: Selection
  visited?: number
  arrivals?: number[]
  legs?: Drive['legs']
  roadLegs?: Drive['legs']
  estimate?: StartEstimate
  change?: (s: Slot) => void
  focus?: Slot
  live: boolean
}) {
  return (
    <ol className="route-list">
      {p.stops.map((s, i) => {
        const v = selected[s.slot],
          at = arrivals?.[i - visited - 1],
          drive = legs?.[i - visited]
        const road = routePoint(roadLegs, i - visited)
        const offset = road && v && (i > visited || !visited) ? metres(road, v.point) : 0
        return (
          <li
            key={s.slot}
            className={(focus === s.slot ? 'focus ' : '') + (i > 0 && i <= visited ? 'done' : '')}
          >
            <span className="number">{i > 0 && i <= visited ? <Check size={14} /> : i + 1}</span>
            <div className="line-name">
              <strong>
                {s.kind === 'return' && selected.start
                  ? 'Return to ' + selected.start.name
                  : v?.name || s.query}
              </strong>
              {v?.address && <small>{v.address}</small>}
              {offset > 75 && (
                <small className="access-note">
                  Pin {i + 1} marks the driving {i ? 'arrival' : 'start'}, about{' '}
                  {Math.round(offset / 10) * 10} m from the place marker. Check access.
                </small>
              )}
              {i === 0 && estimate?.nearAddress && (
                <>
                  <small>Near {estimate.nearAddress}</small>
                  <Credits live={live} />
                </>
              )}
              {i === 0 && estimate && (!estimate.radius || estimate.radius > 50) && (
                <small className="accuracy">
                  Approximate start · {accuracyText(estimate.radius)}
                  {legs && live ? ' · Pin 1 marks the route start.' : ''}
                </small>
              )}
              {!!s.minutes && <small>{s.minutes} min planned</small>}
              {s.parking !== 'none' && (
                <small>
                  Accessible parking · {s.parking}
                  {v?.parking === true ? ' · reported by provider' : ''}
                </small>
              )}
              {s.quiet !== 'none' && <small>Quiet setting · {s.quiet} · unverified</small>}
              {!!v?.credits.length && <Credits live={live} p={v} />}
              {drive && (
                <span className="leg-detail">
                  <CarFront size={14} aria-hidden="true" /> {readableMinutes(drive.ms)} drive ·{' '}
                  {(drive.distance / 1000).toFixed(1)} km
                </span>
              )}
            </div>
            <div className="stop-end">
              {at && <time>{clock(at)}</time>}
              {change && v && (
                <button
                  className="text-btn"
                  onClick={() => change(s.slot)}
                  aria-label={'Change ' + v.name}
                >
                  Change
                </button>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
export function Results({
  choices,
  choose,
  more,
  canMore,
  live,
  voice,
}: {
  voice?: boolean
  choices: Candidate[]
  choose: (v: Candidate) => void
  more: () => void
  canMore: boolean
  live: boolean
}) {
  return (
    <div className="choices">
      {choices.length ? (
        choices.map((p, i) => (
          <div className="result" key={p.id}>
            <button onClick={() => choose(p)}>
              <span className="letter">{String.fromCharCode(65 + i)}</span>
              <span>
                {voice && (
                  <small className="say-option">Say “Option {['one', 'two', 'three'][i]}”</small>
                )}
                <strong>{p.name}</strong>
                <small>{p.address}</small>
                {p.parking === true && <small>Accessible parking reported</small>}
              </span>
              <ArrowRight size={17} />
            </button>
            {!!p.credits.length && <Credits live={live} p={p} />}
          </div>
        ))
      ) : (
        <p className="warning">
          No matching place here.{' '}
          {canMore ? 'Try a wider area or enter an address.' : 'Try another name or street address.'}
        </p>
      )}
      <Credits live={live} />
      {canMore && (
        <button className="text-btn" onClick={more}>
          <MapPin size={16} />
          Search a wider area
        </button>
      )}
    </div>
  )
}
export function Summary({
  quote,
  plan,
  previous,
  visited = 0,
  active = false,
  openGuide,
}: {
  quote: Quote
  plan: Plan
  previous?: Quote
  visited?: number
  active?: boolean
  openGuide: () => void
}) {
  const t = quote.timing
  const slackMinutes = Math.floor(Math.max(0, t.slack ?? 0) / 60000)
  const early = slackMinutes ? readableMinutes(slackMinutes * 60000) + ' early' : 'Less than 1 min early'
  const delta = previous
    ? t.driving + t.atStops - (previous.timing.driving + previous.timing.atStops)
    : null
  return (
    <div>
      <div className="eyebrow">
        <Route size={15} />
        {active ? 'Estimated arrival' : 'Route estimate'}
      </div>
      <div className="arrival">
        <h1>{clock(t.arrival)}</h1>
        <span>{(t.distance / 1000).toFixed(1)} km</span>
      </div>
      {plan.deadline && (
        <div className={'slack ' + (!t.feasible ? 'late' : '')}>
          {t.feasible
            ? t.slack === 0
              ? 'Exactly on time'
              : early
            : t.slack === 0
              ? 'Must arrive earlier'
              : readableMinutes(-t.slack!) + ' late'}{' '}
          · {plan.strict ? 'before' : 'by'} {clock(plan.deadline)}
        </div>
      )}
      {delta !== null && (
        <p className="change">
          <RefreshCw size={15} />
          {delta === 0
            ? 'Same planned duration'
            : readableMinutes(delta) + (delta > 0 ? ' longer' : ' shorter')}{' '}
          · previous ETA {clock(previous!.timing.arrival)}
        </p>
      )}
      <div className="metrics">
        <span>
          Drive <strong>{readableMinutes(t.driving)}</strong>
        </span>
        <span>
          At stops <strong>{readableMinutes(t.atStops)}</strong>
        </span>
        <span>
          Total <strong>{readableMinutes(t.driving + t.atStops)}</strong>
        </span>
      </div>
      <div className="estimate-source">
        <span className="footnote">
          <span className="provider">{quote.drive.source}</span> ·{' '}
          {active && visited ? 'Remaining · ' : ''}
          {clock(quote.created)}
        </span>
        <button className="text-btn" type="button" aria-controls="arrival-guide" onClick={openGuide}>
          <BookOpen size={16} aria-hidden="true" /> Arrival guide
        </button>
      </div>
      {quote.drive.fallback && (
        <p className="footnote">This estimate uses a route without a live traffic update.</p>
      )}
      {quote.issues.map((x) => (
        <div key={x.slot + x.reason} className="warning">
          <TriangleAlert size={16} />{' '}
          {x.reason === 'deadline'
            ? 'There isn’t enough time. Change your deadline or remove a stop.'
            : `${x.reason === 'parking' ? 'Accessible parking' : 'A quiet setting'} is unverified at ${plan.stops.find((s) => s.slot === x.slot)?.query}. Choose another place or change the requirement.`}
        </div>
      ))}
    </div>
  )
}
const reasons: Record<string, string> = {
  current: 'I can’t check whether this facility is operating now.',
  occupancy: 'I can’t verify whether a space is free right now.',
  unsupported: 'There’s no reviewed source for this detail. Check with the venue.',
  unlisted: 'No reviewed guide for this exact place. Check with the venue.',
  conflict: 'The sources don’t agree. Confirm with the venue.',
  expired: 'This guide is out of date. Check with the venue.',
  ambiguous: 'Which entrance or parking area do you mean?',
  invalid_selection: 'There isn’t enough evidence to answer that.',
}
export function ArrivalGuide({
  target,
  selected,
  manual,
  initial,
}: {
  target: Trip | Draft
  selected: Selection
  manual: boolean
  initial?: string
}) {
  const venues = target.plan.stops.filter((s) => s.slot !== 'start' && !!selected[s.slot])
  const [slot, setSlot] = useState<Slot>(venues.at(-1)?.slot ?? 'end'),
    [q, question] = useState(''),
    [result, set] = useState<Answer>(),
    [status, message] = useState(''),
    [busy, wait] = useState(false)
  const answer = useRef<HTMLDivElement>(null),
    reveal = useRef(false)
  const seq = useRef(0),
    auto = useRef(false),
    pending = useRef<AbortController | null>(null)
  function stopQuestion() {
    pending.current?.abort()
    seq.current++
  }
  useEffect(() => () => stopQuestion(), [])
  async function ask(text: string, userInitiated = true) {
    stopQuestion()
    reveal.current = userInitiated
    const cancel = new AbortController()
    pending.current = cancel
    const run = seq.current
    wait(true)
    set(undefined)
    message('')
    question(text)
    try {
      const draft = 'version' in target
      const data = await api<Answer>(
        (draft ? 'drafts/' : 'trips/') + target.id + '/arrival',
        {
          journey: draft ? target.journey : target.id,
          choice: selected[slot],
          target: slot,
          question: text,
          manual,
        },
        {
          version: draft ? target.version : target.revision,
          signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(8200)]),
        },
      )
      if (seq.current === run) set(data)
    } catch (e) {
      if (seq.current === run) message(explain(e))
    } finally {
      if (seq.current === run) wait(false)
    }
  }
  useEffect(() => {
    if (initial && !auto.current) {
      auto.current = true
      void ask(initial, false)
    }
  }, [initial])
  useEffect(() => {
    if (!busy && reveal.current && (result || status)) {
      reveal.current = false
      answer.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [busy, result, status])
  return (
    <section id="arrival-guide" aria-labelledby="guide-heading" className="arrival-guide">
      <h2 id="guide-heading" tabIndex={-1}>
        <BookOpen size={18} />
        Arrival at {selected[slot]?.name}
      </h2>
      {venues.length > 1 && (
        <select
          aria-label="Venue for guidance"
          value={slot}
          onChange={(e) => {
            stopQuestion()
            set(undefined)
            question('')
            message('')
            wait(false)
            setSlot(e.target.value as Slot)
          }}
        >
          {venues.map((s) => (
            <option value={s.slot} key={s.slot}>
              {selected[s.slot]?.name ?? s.query}
            </option>
          ))}
        </select>
      )}
      <div className="row wrap">
        {['Nearest elevator?', 'Lift from parkade?', 'Accessible parking?', 'Any spaces free now?'].map(
          (t) => (
            <button key={t} disabled={busy} className="chip" onClick={() => ask(t)}>
              {t}
            </button>
          ),
        )}
      </div>
      <form
        className="input-wrap"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) void ask(q)
        }}
      >
        <input
          maxLength={240}
          aria-label="Question about this place"
          placeholder="Ask about this place"
          value={q}
          onChange={(e) => question(e.target.value)}
        />
        <button disabled={busy || !q.trim()} className="icon" aria-label="Ask">
          <ArrowRight />
        </button>
      </form>
      <div className="guide-answer" ref={answer} aria-live="polite">
        {busy ? 'Checking the guide…' : status}
        {result?.reason && (
          <div className="warning">
            {reasons[result.reason] ?? 'Guidance is unavailable. Check with the venue.'}
          </div>
        )}
        {result?.claims.length ? (
          <small className="source-note">
            Reviewed venue guidance ·{' '}
            {result.method === 'model'
              ? 'AI-selected excerpts'
              : result.method === 'hybrid'
                ? 'Hybrid search'
                : 'Direct source match'}
          </small>
        ) : null}
        {result?.claims.map((u) => (
          <div key={u.id} className="claim">
            <p>{u.summary}</p>
            <details>
              <summary>
                {u.title} · checked {u.checked}
              </summary>
              <p>{u.passage}</p>
              <a href={u.url} rel="noreferrer" target="_blank">
                Read source · {u.section} <ExternalLink size={13} />
              </a>
            </details>
          </div>
        ))}
      </div>
    </section>
  )
}
export function rebase(q: Quote, trip: Trip, now: number) {
  const drive = {
    ...q.drive,
    legs: q.drive.legs.slice(q.drive.legs.length - (trip.plan.stops.length - trip.visited - 1)),
  }
  return { ...q, drive, timing: calculate(trip.plan, drive, now, trip.visited, trip.stoppedAt) }
}
