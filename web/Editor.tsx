import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  LocateFixed,
  MapPin,
  Plus,
  RefreshCw,
  Route,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useState } from 'react'
import {
  returnLabel,
  stopLimit,
  defaultDwell,
  inputStop,
  localInstant,
  nextSlot,
  timeField,
  type Stop,
  type Plan,
  type Kind,
  type Slot,
} from '../domain/trip'
import { accuracyText, type StartEstimate } from './location'
import { Primary } from './chrome'
import type { Session } from './api'
export const sample =
  'Take me to the mall and stop for gas. I need accessible parking at the mall. Which entrance is near a lift?'
export const emptyPlan = (): Plan => ({
  stops: [inputStop('start', ''), inputStop('end', '')],
  deadline: null,
  strict: false,
})
export function edit(p: Plan, s: Stop, changes: Partial<Stop>): Plan {
  return { ...p, stops: p.stops.map((v) => (v.slot === s.slot ? { ...v, ...changes } : v)) }
}
export function addStop(p: Plan, kind: Kind = 'venue', after?: Slot): Plan {
  const key = nextSlot(p.stops)
  if (!key) return p
  const stops = [...p.stops]
  const query =
    kind === 'fuel'
      ? 'Gas station'
      : kind === 'coffee'
        ? 'Coffee shop'
        : kind === 'pharmacy'
          ? 'Pharmacy'
          : ''
  stops.splice(
    after ? stops.findIndex((s) => s.slot === after) + 1 : stops.length - 1,
    0,
    inputStop(key, query, kind),
  )
  return { ...p, stops }
}
export function roundTrip(p: Plan): Plan {
  const end = p.stops.at(-1)!
  if (end.kind === 'return') return edit(p, end, inputStop('end', ''))
  const key = nextSlot(p.stops)
  if (!key && end.query.trim()) return p
  const stops = p.stops.slice(0, -1)
  if (key && (end.query.trim() || stops.length === 1))
    stops.push({ ...end, slot: key, minutes: defaultDwell(end.kind) })
  return { ...p, stops: [...stops, inputStop('end', returnLabel, 'return')] }
}
export function ManualFields({
  value,
  onChange,
  locked,
  visited,
}: {
  value: Plan
  onChange: (p: Plan) => void
  locked: boolean
  visited: number
}) {
  const [open, setOpen] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const loop = value.stops.at(-1)!.kind === 'return'
  const full = !nextSlot(value.stops)
  const [limit, showLimit] = useState(false)
  return (
    <div className="manual">
      {value.stops.map((s, i) => {
        if (!i || i <= visited) return null
        const end = s.slot === 'end'
        if (s.kind === 'return')
          return (
            <div className="row manual-line" key={s.slot}>
              <CornerDownRight size={18} />
              <strong>Return to start</strong>
            </div>
          )
        const change = (changes: Partial<Stop>) => onChange(edit(value, s, changes))
        const reorder = (delta: number) => {
          const stops = [...value.stops]
          stops.splice(i, 1)
          stops.splice(i + delta, 0, s)
          onChange({ ...value, stops })
        }
        return (
          <div className="manual-line" key={s.slot}>
            <div className="row spaced">
              <label htmlFor={s.slot}>{end ? 'Destination' : 'Stop ' + (i - visited)}</label>
              {!end && (
                <div className="row mini">
                  {i > visited + 1 && (
                    <button
                      type="button"
                      className="icon"
                      aria-label="Move earlier"
                      onClick={() => reorder(-1)}
                    >
                      <ChevronUp />
                    </button>
                  )}
                  {i < value.stops.length - 2 && (
                    <button
                      type="button"
                      className="icon"
                      aria-label="Move later"
                      onClick={() => reorder(1)}
                    >
                      <ChevronDown />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon"
                    aria-label="Remove stop"
                    onClick={() =>
                      onChange({
                        ...value,
                        stops:
                          loop && value.stops.length === 3
                            ? [value.stops[0]!, inputStop('end', '')]
                            : value.stops.filter((t) => t.slot !== s.slot),
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
              )}
            </div>
            <div className="input-wrap">
              <MapPin size={18} />
              <input
                required
                id={s.slot}
                readOnly={locked && end}
                maxLength={160}
                placeholder={end ? 'Street address or place' : 'Search by name or address'}
                value={s.query}
                onChange={(e) =>
                  change({
                    query: e.target.value,
                    kind: /^\s*\d/.test(e.target.value) ? 'address' : 'venue',
                  })
                }
              />
            </div>
            <div className="row spaced mini">
              {!end && (
                <label className="minutes">
                  <input
                    aria-label={'Minutes at stop ' + i}
                    type="number"
                    min="0"
                    max="180"
                    required
                    value={s.minutes}
                    onChange={(e) => change({ minutes: Number(e.target.value) })}
                  />{' '}
                  min
                </label>
              )}
              <button
                type="button"
                className="text-btn"
                onClick={() => setOpen(open === s.slot ? undefined : s.slot)}
                aria-expanded={open === s.slot}
              >
                <SlidersHorizontal size={15} />
                {s.parking === 'required' ? 'Parking required' : 'Stop details'}
              </button>
            </div>
            {open === s.slot && (
              <div className="options">
                {!end && (
                  <label>
                    Search type
                    <select
                      value={s.kind}
                      onChange={(e) => {
                        const kind = e.target.value as Kind
                        change({ kind, minutes: defaultDwell(kind) })
                      }}
                    >
                      <option value="venue">Place</option>
                      <option value="address">Address</option>
                      <option value="fuel">Fuel</option>
                      <option value="pharmacy">Pharmacy</option>
                      <option value="coffee">Café</option>
                    </select>
                  </label>
                )}
                {(['parking', 'quiet'] as const).map((k) => (
                  <label key={k}>
                    {k === 'parking' ? 'Accessible parking' : 'Quiet setting'}
                    <select value={s[k]} onChange={(e) => change({ [k]: e.target.value })}>
                      <option value="none">No constraint</option>
                      <option value="preferred">Preferred</option>
                      <option value="required">Required</option>
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>
        )
      })}
      <div className="row wrap">
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            if (full) showLimit(true)
            else {
              showLimit(false)
              onChange(addStop(value))
            }
          }}
        >
          <Plus size={17} />
          Add stop
        </button>
        {!full &&
          (['fuel', 'coffee', 'pharmacy'] as const).map((k) => (
            <button key={k} type="button" className="chip" onClick={() => onChange(addStop(value, k))}>
              {k === 'fuel' ? 'Fuel' : k === 'coffee' ? 'Coffee' : 'Pharmacy'}
            </button>
          ))}
        {!locked && (
          <button
            type="button"
            aria-pressed={loop}
            className="text-btn"
            onClick={() => {
              const next = roundTrip(value)
              showLimit(next === value)
              onChange(next)
            }}
          >
            <CornerDownRight size={16} />
            {loop ? 'Use another destination' : 'Return to start'}
          </button>
        )}
      </div>
      {full && limit && (
        <div role="alert" className="warning">
          {stopLimit}
        </div>
      )}
      <div className="deadline">
        {!value.deadline ? (
          <button
            type="button"
            className="text-btn"
            onClick={() =>
              onChange({ ...value, deadline: Math.ceil((Date.now() + 3600000) / 60000) * 60000 })
            }
          >
            <CalendarClock size={17} />
            Set arrival deadline
          </button>
        ) : (
          <>
            <label htmlFor="time">Arrival deadline · Newfoundland time</label>
            <div className="row">
              <select
                aria-label="Deadline comparison"
                value={value.strict ? 'before' : 'by'}
                onChange={(e) => onChange({ ...value, strict: e.target.value === 'before' })}
              >
                <option value="by">By</option>
                <option value="before">Before</option>
              </select>
              <input
                id="time"
                type="datetime-local"
                required
                defaultValue={timeField(value.deadline)}
                onChange={(e) => {
                  const ms = localInstant(e.currentTarget.value, Date.now())
                  e.currentTarget.setCustomValidity(ms ? '' : 'Choose an unambiguous future time.')
                  setInvalid(!ms)
                  if (ms) onChange({ ...value, deadline: ms })
                }}
              />
              <button
                type="button"
                aria-label="Remove deadline"
                className="icon"
                onClick={() => {
                  onChange({ ...value, deadline: null, strict: false })
                  setInvalid(false)
                }}
              >
                <X />
              </button>
            </div>
            {invalid && <div className="warning">Choose a future time that occurs once.</div>}
          </>
        )}
      </div>
    </div>
  )
}
export type EditorProps = {
  session: Session
  manual: boolean
  setManual: (v: boolean) => void
  p: Plan
  setPlan: (p: Plan) => void
  text: string
  setText: (s: string) => void
  onLocate: () => void
  estimate?: StartEstimate
  locating: boolean
  shared: boolean
  busy: boolean
  status: string
  submit: () => void
  active: boolean
  visited: number
  started: boolean
  warning: string
  retry?: () => void
  reset: () => void
}
export function Editor({
  session,
  manual,
  setManual,
  p,
  setPlan,
  text,
  setText,
  onLocate,
  estimate,
  locating,
  shared,
  busy,
  status,
  submit,
  active,
  visited,
  started,
  warning,
  retry,
  reset,
}: EditorProps) {
  const start = p.stops[0]!
  const cap = session.capacity
  function example() {
    setManual(false)
    setText(sample)
    setPlan({
      ...emptyPlan(),
      stops: [start.query.trim() ? start : inputStop('start', 'The Rooms'), inputStop('end', '')],
    })
  }
  return (
    <form
      className={manual ? 'composer manual-mode' : 'composer'}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="eyebrow">
        <span className="live-dot" />
        St. John’s, NL
      </div>
      <h1>{active ? 'Change your trip' : started ? 'Edit your trip' : 'Where to?'}</h1>
      <div className="switch" aria-label="Input mode">
        <button
          type="button"
          disabled={busy || locating}
          aria-pressed={!manual}
          onClick={() => setManual(false)}
        >
          <Sparkles size={16} />
          Describe trip
        </button>
        <button
          type="button"
          disabled={busy || locating}
          aria-pressed={manual}
          onClick={() => setManual(true)}
        >
          <Route size={17} />
          Addresses
        </button>
      </div>
      {warning && (
        <div role="alert" className="warning">
          {warning}
          {retry && (
            <button type="button" className="text-btn" disabled={busy || locating} onClick={retry}>
              <RefreshCw size={15} />
              Retry original request
            </button>
          )}
        </div>
      )}
      <fieldset disabled={busy || locating} className="stack">
        {!active && (
          <div>
            <div className="row spaced">
              <label htmlFor="origin">Starting point</label>
              <button type="button" className="text-btn" disabled={locating} onClick={onLocate}>
                <LocateFixed size={16} />
                {locating ? 'Locating…' : shared ? 'Update location' : 'Use my location'}
              </button>
            </div>
            <div className={'input-wrap' + (shared ? ' located' : '')}>
              <span className="start-dot" />
              <input
                id="origin"
                autoComplete="off"
                required={!shared}
                readOnly={shared}
                maxLength={160}
                value={start.query}
                placeholder="Address or landmark"
                onChange={(e) =>
                  setPlan(
                    edit(p, start, {
                      query: e.target.value,
                      kind: /^\s*\d/.test(e.target.value) ? 'address' : 'venue',
                    }),
                  )
                }
              />
              {!!start.query && (
                <button
                  type="button"
                  className="icon"
                  aria-label="Clear starting point"
                  onClick={() => setPlan(edit(p, start, { kind: 'venue', query: '' }))}
                >
                  <X />
                </button>
              )}
            </div>
            {shared && estimate && (
              <small className="accuracy" role="status">
                {accuracyText(estimate.radius)}
                {(!estimate.radius || estimate.radius > 50) && ' · Review the start on the map'}
              </small>
            )}
          </div>
        )}
        {!manual ? (
          <div>
            <label htmlFor="intent">{active ? 'What should change?' : 'Trip request'}</label>
            <textarea
              id="intent"
              required
              rows={4}
              maxLength={800}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                active
                  ? 'Add a pharmacy after fuel. Keep my deadline.'
                  : 'Tell us where you’re headed, any stops and when you need to arrive.'
              }
            />
            {!started && (
              <button type="button" className="example" onClick={example}>
                <CornerDownRight size={17} />
                <span>Try a St. John’s trip</span>
                {text === sample && <Check size={16} />}
              </button>
            )}
          </div>
        ) : (
          <>
            <ManualFields value={p} onChange={setPlan} locked={active} visited={visited} />
            {text && (
              <details className="retained" open>
                <summary>Your original request</summary>
                <p>{text}</p>
              </details>
            )}
          </>
        )}
      </fieldset>
      <div className="form-action">
        <Primary
          type="submit"
          disabled={
            locating || (!started && (!session.enabled || !cap.left || !cap.today || !!cap.providerWait))
          }
          busy={busy}
        >
          {busy ? status : active ? 'Review changes' : started ? 'Find places' : 'Plan trip'}
        </Primary>
      </div>
      {started ? (
        <button type="button" className="text-btn center" disabled={busy || locating} onClick={reset}>
          {active ? 'Keep current trip' : 'Cancel planning'}
        </button>
      ) : (
        <p className="footnote">
          {!session.enabled
            ? 'New trips are paused. History and evaluation are still available.'
            : cap.providerWait
              ? 'The daily map allowance is low. Try again after the reset.'
              : !cap.left || !cap.today
                ? 'The shared allowance is full. Check back later.'
                : session.validation
                  ? 'Planning uses one test start. Edits and reroutes use the same start.'
                  : 'Planning uses one shared start. Edits and reroutes use the same start.'}
        </p>
      )}
    </form>
  )
}
