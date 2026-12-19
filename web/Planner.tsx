import { useEffect, useReducer, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronUp,
  Clock3,
  History,
  LoaderCircle,
  MapPin,
  RefreshCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import {
  asLocal,
  clock,
  inputStop,
  plan as planSchema,
  type Candidate,
  type Draft,
  type HistoryItem,
  type Plan,
  type Point,
  type Quote,
  type Selection,
  type Slot,
  type Trip,
} from '../domain/trip'
import { api, explain, Problem, type Session } from './api'
import { closest, isNearbyEnd, nearbyPattern, searchPhrase } from '../domain/nearby'
import { localHint, routePoint } from '../domain/local-places'
import { isAddressCorrection } from '../domain/address'
import './places.css'
import { Brand, LegalLinks, Panel, Primary } from './chrome'
import { useNavigation, NavigationControls, type ChangeReason } from './navigation'
import { locateStart, type StartEstimate } from './location'
import { Evaluation } from './Evaluation'
import { useVoice } from './Voice'
import type { Cue } from './listener'
import { replies, type Spoken, type VoiceStage } from '../domain/voice'
import { MapPane, type Pin } from './Map'
import { Editor, emptyPlan, edit } from './Editor'
import { ArrivalGuide, Results, RouteList, Summary, rebase } from './Itinerary'

type Working = {
  draft: Draft
  selected: Selection
  fix?: Point
  reason?: ChangeReason
  simulated?: boolean
  comparison?: string
  matches?: { choices: Candidate[]; wide: boolean }
}
type Active = { trip: Trip; quote: Quote; selected: Selection; fix?: Point; simulated?: boolean }
type View =
  | { stage: 'editor' }
  | { stage: 'lookup'; w: Working; slot: Slot; choices: Candidate[]; wide: boolean }
  | { stage: 'review'; w: Working; quote: Quote }
  | { stage: 'active' }
type State = {
  view: View
  journey?: string
  active?: Active
  draft?: Draft
  selected: Selection
  p: Plan
  manual: boolean
  text: string
  fix?: Point
  hint: string
}
function initial(): State {
  return { view: { stage: 'editor' }, p: emptyPlan(), manual: false, text: '', selected: {}, hint: '' }
}
type Action = { type: 'update'; patch: Partial<State> } | { type: 'reset' }
function reducer(state: State, a: Action): State {
  if (a.type === 'reset') return initial()
  return { ...state, ...a.patch }
}
const isCategory = (kind?: string) => ['fuel', 'pharmacy', 'coffee'].includes(kind ?? '')
function nextLookup(p: Plan, selected: Selection) {
  const first = p.stops.find((s) => s.kind !== 'gps' && s.kind !== 'return' && !selected[s.slot])
  const destination = p.stops.at(-1)!
  // Only an along-route search needs its destination before the next stop.
  // Named pickups and explicit proximity searches follow the visit order.
  if (
    first &&
    isCategory(first.kind) &&
    !nearbyPattern.test(first.query) &&
    destination.kind !== 'return' &&
    !selected.end
  )
    return destination
  return first
}
function matching(old: Plan, p: Plan, selected: Selection) {
  const result: Selection = {}
  p.stops.forEach((s) => {
    const from = old.stops.find((t) => t.slot === s.slot)
    if (from?.kind === s.kind && from.query === s.query && selected[s.slot])
      result[s.slot] = selected[s.slot]
  })
  return result
}
const titleFor = (s: string) =>
  /^(the )?mall$/i.test(s) ? 'Which mall?' : `Choose ${s.length > 35 ? 'a place' : s}`
export function Planner({ initialSession, logout }: { initialSession: Session; logout: () => void }) {
  const [session, updateSession] = useState(initialSession)
  const [state, dispatch] = useReducer(reducer, undefined, initial)
  const { view, p, active, selected, manual, text, fix, journey, draft, hint } = state
  const [panel, show] = useState<
    'history' | 'privacy' | 'evaluation' | 'erase' | 'finish' | 'consent' | 'reset'
  >()
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [issue, setIssue] = useState<{ message: string; code?: string }>({ message: '' })
  const error = issue.message
  const warn = (message: string, code?: string) => setIssue({ message, code })
  const [status, progress] = useState(''),
    [locating, locate] = useState(false)
  const [sheet, setSheet] = useState<0 | 1 | 2>(1)
  const [save, consent] = useState(session.saveHistory)
  const scroll = useRef<HTMLDivElement>(null)
  const [estimate, position] = useState<StartEstimate>()
  const labelledJourney = useRef<string | undefined>(undefined)
  const acquiring = useRef<(() => void) | undefined>(undefined)
  function stopFinding() {
    acquiring.current?.()
    acquiring.current = undefined
  }
  useEffect(() => {
    const pause = () => {
      if (document.hidden) {
        stopFinding()
        locate(false)
      }
    }
    document.addEventListener('visibilitychange', pause)
    return () => {
      stopFinding()
      document.removeEventListener('visibilitychange', pause)
    }
  }, [])
  const attempt = useRef(0),
    admission = useRef<{ payload: object; key: string } | null>(null)
  const proposalKey = useRef<string | undefined>(undefined)
  const busy = !!status,
    live = !session.synthetic
  const update = (patch: Partial<State>) => dispatch({ type: 'update', patch })
  const w = view.stage === 'lookup' || view.stage === 'review' ? view.w : null
  const choice = view.stage === 'lookup' ? view : null
  const nav = useNavigation(active, view.stage === 'active' && !busy && !panel, reroute)
  const quote = view.stage === 'review' ? view.quote : view.stage === 'active' ? nav.timing : undefined
  const shown = active && view.stage === 'active' ? active.trip.plan : (w?.draft.plan ?? p)
  const known = w?.selected ?? selected
  const visited = active?.trip.visited ?? 0
  const initialFix =
    visited === 0 && shown.stops[0]?.kind === 'gps' && estimate && fix === estimate.point
      ? estimate
      : undefined
  const approximate =
    initialFix && (!initialFix.radius || initialFix.radius > 50) ? initialFix : undefined
  const pins: Pin[] = []
  shown.stops.forEach((s, i) => {
    const road = live ? routePoint(quote?.drive.legs, i - visited) : undefined
    const pt =
      road ??
      (i === visited && (w?.reason || active?.fix) && active ? (w?.fix ?? active.fix) : undefined) ??
      known[s.slot]?.point ??
      (s.kind === 'gps' ? fix : undefined)
    if (s.kind === 'return') {
      const first = pins[0]
      if (!visited && first && (!active || (!w?.fix && !active.fix) || estimate?.point === fix)) {
        first.label = '1↩'
        first.name += ' · return here'
      } else {
        const home = road ?? known.start?.point ?? estimate?.point
        if (home) pins.push({ point: home, name: 'Return to start', label: String(i + 1), finish: true })
      }
      return
    }
    if (pt && i >= visited)
      pins.push({
        point: pt,
        name: known[s.slot]?.name ?? s.query,
        label: String(i + 1),
        finish: s.slot === 'end',
      })
  })
  choice?.choices.forEach((v, i) =>
    pins.push({ point: v.point, label: String.fromCharCode(i + 65), name: v.name, choice: v }),
  )
  useEffect(() => {
    const node = scroll.current
    node?.scrollTo(0, 0)
    if (view.stage === 'editor') return
    setSheet(1)
    const title = node?.querySelector('h1')
    if (title) {
      title.tabIndex = -1
      title.focus({ preventScroll: true })
    }
  }, [view.stage, choice?.slot, choice?.wide, quote?.id])
  function openGuide() {
    if (window.matchMedia('(max-width:740px)').matches) setSheet(2)
    requestAnimationFrame(() => {
      const heading = scroll.current?.querySelector<HTMLElement>('#guide-heading')
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView({ block: 'start' })
    })
  }
  useEffect(() => {
    const offline = () => warn('You’re offline. The last estimate may be stale. Reconnect to refresh.')
    window.addEventListener('offline', offline)
    return () => window.removeEventListener('offline', offline)
  }, [])
  async function refresh() {
    try {
      updateSession(await api<Session>('session'))
    } catch (e) {
      if (e instanceof Problem && e.code === 'UNAUTHORIZED') logout()
    }
  }
  function failed(e: unknown) {
    if (e instanceof Problem && ['UNAUTHORIZED', 'SESSION_EXPIRED'].includes(e.code)) logout()
    else warn(explain(e), e instanceof Problem ? e.code : undefined)
  }
  async function run(label: string, work: () => Promise<void>) {
    if (busy) return
    const seq = ++attempt.current
    progress(label)
    warn('')
    try {
      await work()
    } catch (e) {
      if (seq === attempt.current) failed(e)
    } finally {
      if (seq === attempt.current) progress('')
    }
  }
  function revise(p2: Plan) {
    if (error) warn('')
    if (p2.stops[0]?.kind !== 'gps') {
      stopFinding()
      position(undefined)
    }
    update({
      p: p2,
      selected: matching(p, p2, selected),
      fix: p2.stops[0]?.kind === 'gps' ? fix : undefined,
    })
  }
  function startLocation() {
    show(undefined)
    warn('')
    stopFinding()
    if (!navigator.geolocation || !isSecureContext) {
      warn('This browser doesn’t support location sharing.')
      return
    }
    locate(true)
    acquiring.current = locateStart(
      navigator.geolocation,
      (value, first) => {
        locate(false)
        position(value)
        if (!first) {
          update({ fix: value.point })
          return
        }
        const next = edit(p, p.stops[0]!, inputStop('start', 'Current location', 'gps'))
        update({ p: next, selected: matching(p, next, selected), fix: value.point })
      },
      (reason) => {
        locate(false)
        if (reason === 'denied') {
          position(undefined)
          update({
            fix: undefined,
            p: p.stops[0]?.kind === 'gps' ? edit(p, p.stops[0], inputStop('start', '')) : p,
          })
          warn('Location permission denied. Allow location in your browser settings to try again.')
        } else
          warn(
            reason === 'outside'
              ? 'Your device is outside the St. John’s review area.'
              : 'Your device hasn’t returned a location yet. Tap Use my location to retry.',
          )
      },
    )
  }
  async function resolve(work: Working, wide = false) {
    const { draft: d, selected: current } = work
    const next = nextLookup(d.plan, current)
    update({ draft: d, p: d.plan, selected: current })
    // Reverse lookup is optional decoration. A failed or late address must
    // neither block routing nor attach itself to a new device estimate.
    const point = work.fix
    if (point && !active && d.plan.stops[0]!.kind === 'gps' && labelledJourney.current !== d.journey) {
      labelledJourney.current = d.journey
      void api<{ address: string | null }>(
        'drafts/' + d.id + '/origin',
        { journey: d.journey, fix: point },
        { version: d.version, signal: AbortSignal.timeout(5500) },
      )
        .then(({ address }) => {
          if (address)
            position((prev) => (prev?.point === point ? { ...prev, nearAddress: address } : prev))
        })
        .catch(() => {})
    }
    if (next) {
      progress('Finding ' + next.query + '…')
      const result = await api<{ choices: Candidate[] }>(
        'places/search',
        { journey: d.journey, draft: d.id, target: next.slot, selected: current, fix: work.fix, wide },
        { version: d.version },
      )
      const simple = !active && isNearbyEnd(next) && d.plan.stops.length === 2
      const choices = simple
        ? result.choices.filter((item) => item.id !== current.start?.id)
        : result.choices
      const lookup = simple ? { ...work, matches: { choices, wide } } : work
      // The closest returned candidate is only a preview. The user can inspect
      // the remaining signed results and still has to approve the route.
      if (
        simple &&
        !wide &&
        closest.test(next.query) &&
        choices[0] &&
        d.plan.deadline === null &&
        next.parking === 'none' &&
        next.quiet === 'none'
      ) {
        const selection = { ...current, end: choices[0] }
        const saved = await saveDraft(d.journey, d.plan, selection, d)
        try {
          await resolve({ ...lookup, draft: saved, selected: selection })
        } catch (e) {
          update({
            draft: saved,
            selected: current,
            view: { stage: 'lookup', w: { ...lookup, draft: saved }, slot: 'end', choices, wide },
          })
          failed(e)
        }
        return
      }
      update({ view: { stage: 'lookup', w: lookup, slot: next.slot, choices, wide } })
      return
    }
    progress('Calculating route…')
    const q = await api<Quote>(
      'drafts/' + d.id + '/quotes',
      {
        journey: d.journey,
        selected: current,
        fix: work.fix,
        home: active && d.plan.stops.at(-1)?.kind === 'return' ? estimate?.point : undefined,
        reason: work.reason ?? (active ? 'edit' : 'plan'),
      },
      { version: d.version },
    )
    update({ view: { stage: 'review', w: work, quote: q } })
  }
  async function saveDraft(j: string, model: Plan, choices: Selection, prev?: Draft) {
    const url = prev ? 'drafts/' + prev.id : active ? 'trips/' + j + '/revisions' : 'drafts'
    const updated = await api<Draft>(
      url,
      {
        journey: j,
        plan: model,
        selected: choices,
        explicitEdit: true,
        recoverFrom: prev ? undefined : proposalKey.current,
        reason: active ? 'edit' : 'plan',
      },
      { method: prev ? 'PATCH' : 'POST', version: prev?.version ?? active?.trip.revision },
    )
    proposalKey.current = undefined
    update({ draft: updated, p: model, selected: choices })
    return updated
  }
  async function refreshTrip(
    current: Active,
    reason: ChangeReason,
    position?: Point,
    simulated = false,
  ) {
    const j = current.trip.id
    const next = await api<Draft>(
      'trips/' + j + '/revisions',
      { journey: j, plan: current.trip.plan, selected: current.selected, explicitEdit: false, reason },
      { version: current.trip.revision },
    )
    update({ draft: next })
    try {
      await resolve({ draft: next, selected: current.selected, fix: position, reason, simulated })
    } catch (e) {
      await api('drafts/' + next.id, { journey: j }, { method: 'DELETE', version: next.version }).catch(
        () => {},
      )
      update({ draft: undefined })
      throw e
    }
  }
  function reroute(reason: ChangeReason, position: Point, simulated: boolean) {
    if (!active || !journey || view.stage !== 'active' || busy) return
    if (simulated) nav.change('off')
    void run(reason === 'reroute' ? 'Checking a new route…' : 'Refreshing ETA…', () =>
      refreshTrip(active, reason, position, simulated),
    )
  }
  function withOrigin(value: string) {
    return edit(
      state.p,
      state.p.stops[0]!,
      inputStop('start', value, /^\s*\d/.test(value) ? 'address' : 'venue'),
    )
  }
  async function start(spoken?: Spoken, retry = false) {
    const p = spoken?.origin ? withOrigin(spoken.origin) : state.p
    const text = spoken?.words ?? state.text
    const manual = !spoken && !retry && state.manual
    if (retry) update({ manual: false, hint: '' })
    if (spoken) update({ view: { stage: 'editor' }, p, text, manual: false, hint: '' })
    stopFinding()
    await run(manual ? 'Checking addresses…' : 'Reading your request…', async () => {
      if (manual && !planSchema.safeParse(p).success) throw new Problem('INVALID_INPUT')
      const controller = new AbortController()
      const seq = attempt.current
      let j = journey
      const timer = manual
        ? undefined
        : window.setTimeout(() => {
            if (attempt.current !== seq) return
            attempt.current++
            controller.abort()
            update({ manual: true })
            warn(explain(new Problem('AI_TIMEOUT')), 'AI_TIMEOUT')
            progress('')
          }, 9750)
      let model = p
      try {
        if (!j) {
          const payload = manual ? { plan: p } : { text, origin: p.stops[0]!.query, gps: !!fix }
          // A slow admission may already have committed when the manual editor opens.
          // Reconcile the same admission even if the user has switched input modes.
          admission.current ??= { payload, key: crypto.randomUUID() }
          const pending = admission.current
          const a = await api<{ journey: string }>('journeys', pending.payload, { key: pending.key })
          if (seq !== attempt.current) return
          admission.current = null
          j = a.journey
          update({ journey: j })
          void refresh()
        }
        if (!manual) {
          if (!session.aiEnabled) throw new Problem('AI_DISABLED')
          proposalKey.current = crypto.randomUUID()
          const r = await api<{ draft?: Draft; clarify?: string }>(
            'interpret',
            {
              journey: j,
              text,
              proof: spoken?.proof,
              origin: p.stops[0]!.query,
              gps: !!fix,
              amend: !!active,
              selected,
              replace: draft ? { draft: draft.id, version: draft.version } : undefined,
            },
            { key: proposalKey.current, signal: controller.signal, version: active?.trip.revision },
          )
          if (seq !== attempt.current) return
          proposalKey.current = undefined
          if (!r.draft) {
            update({ hint: r.clarify ?? 'Please clarify your destination.' })
            return
          }
          clearTimeout(timer)
          model = planSchema.parse(r.draft.plan)
          update({ hint: r.clarify ?? '', draft: r.draft })
          await resolve({ draft: r.draft, selected: matching(p, model, selected), fix })
          return
        }
      } catch (e) {
        if (seq !== attempt.current) return
        if (
          !j &&
          e instanceof Problem &&
          [
            'INVALID_INPUT',
            'ORIGIN_DENIED',
            'CSRF_DENIED',
            'CHECK_DEADLINE',
            'LOCATION_REQUIRED',
            'STOP_LIMIT',
            'TRIP_ONLY',
            'SCOPE_WARNING',
            'SCOPE_PAUSED',
          ].includes(e.code)
        )
          admission.current = null
        if (
          !manual &&
          j &&
          !(
            e instanceof Problem &&
            ['STOP_LIMIT', 'TRIP_ONLY', 'SCOPE_WARNING', 'SCOPE_PAUSED'].includes(e.code)
          )
        )
          update({ manual: true })
        throw e
      } finally {
        clearTimeout(timer)
      }
      const choices = matching(p, model, selected)
      const d = await saveDraft(j, model, choices, draft)
      await resolve({ draft: d, selected: choices, fix })
    })
  }
  function choose(v: Candidate) {
    if (!choice || busy) return
    return run('Checking selection…', async () => {
      const selection = { ...choice.w.selected, [choice.slot]: v }
      const d = await saveDraft(choice.w.draft.journey, choice.w.draft.plan, selection, choice.w.draft)
      try {
        await resolve({ ...choice.w, draft: d, selected: selection })
      } catch (e) {
        update({ view: { stage: 'editor' }, manual: true })
        throw e
      }
    })
  }
  function toEditor(asManual = true, clear?: Slot) {
    const next = { ...selected }
    if (clear) delete next[clear]
    update({
      view: { stage: 'editor' },
      manual: asManual,
      text: active ? '' : text,
      selected: next,
      hint: '',
    })
    warn('')
    setSheet(2)
  }
  function changePlace(slot: Slot) {
    if (!changeable(slot)) {
      warn('A new destination needs a new trip.')
      return
    }
    if (!active && slot === 'end' && view.stage === 'review' && view.w.matches) {
      // Keep verified alternatives in memory for this draft only. Re-opening
      // this list uses no search quota. Picking another place gets a fresh quote.
      const choices = { ...view.w.selected }
      delete choices.end
      update({
        selected: choices,
        view: { stage: 'lookup', w: { ...view.w, selected: choices }, slot, ...view.w.matches },
      })
      warn('')
      return
    }
    toEditor(true, slot)
  }
  // Alternatives use a new server quote. The confirmed revision remains unchanged.
  function compare(model: Plan, comparison: string) {
    if (!journey || busy) return
    const choices = matching(shown, model, known)
    const position = nav.fix ?? w?.fix ?? fix
    const simulated = w?.simulated ?? (nav.mode === 'replay' ? true : active?.simulated)
    void run('Comparing the route…', async () => {
      const next = await saveDraft(journey, model, choices, draft)
      try {
        await resolve({ draft: next, selected: choices, fix: position, simulated, comparison })
      } catch (e) {
        if (active) {
          await api('drafts/' + next.id, { journey }, { method: 'DELETE', version: next.version }).catch(
            () => {},
          )
          update({
            draft: undefined,
            p: active.trip.plan,
            selected: active.selected,
            fix: active.fix,
            view: { stage: 'active' },
          })
        } else update({ view: { stage: 'editor' }, manual: true })
        throw e
      }
    })
  }
  function omit(slot: Slot) {
    const stop = shown.stops.find((s) => s.slot === slot)
    if (!stop || slot === 'start' || slot === 'end' || shown.stops.indexOf(stop) <= visited) return
    compare(
      { ...shown, stops: shown.stops.filter((s) => s.slot !== slot) },
      'Without ' + (known[slot]?.name ?? stop.query),
    )
  }
  function confirm() {
    if (view.stage !== 'review' || !journey) return
    return run('Confirming…', async () => {
      const d = view.w.draft
      const trip = await api<Trip>(
        active ? 'trips/' + journey + '/confirmations' : 'trips',
        { journey, draft: d.id, quote: view.quote.id, confirmed: true, saveHistory: save },
        { version: d.version },
      )
      update({
        view: { stage: 'active' },
        active: {
          trip,
          quote: view.quote,
          selected: view.w.selected,
          fix: view.w.fix,
          simulated: view.w.simulated ?? active?.simulated,
        },
        fix: view.w.fix,
        draft: undefined,
        hint: '',
        text: '',
      })
    })
  }
  async function cancel() {
    await run('Closing plan…', async () => {
      if (draft)
        await api('drafts/' + draft.id, { journey }, { method: 'DELETE', version: draft.version })
      if (active) {
        update({
          view: { stage: 'active' },
          draft: undefined,
          selected: active.selected,
          p: active.trip.plan,
          fix: active.fix,
          text: '',
          hint: '',
        })
        consent(active.trip.saveHistory)
      } else reset()
    })
  }
  function reset() {
    stopFinding()
    position(undefined)
    dispatch({ type: 'reset' })
    show(undefined)
    consent(session.saveHistory)
    admission.current = null
    proposalKey.current = undefined
    setSheet(1)
    void refresh()
  }
  function progressTrip(event: 'arrive' | 'depart' | 'finish') {
    if (!active) return
    show(undefined)
    void run('Updating trip…', async () => {
      const trip = await api<Trip>(
        'trips/' + journey + '/progress',
        { event },
        { version: active.trip.revision },
      )
      if (event === 'finish') {
        reset()
        return
      }
      const current = {
        ...active,
        trip,
        quote: rebase(active.quote, trip, Date.now()),
        fix: undefined,
        simulated: false,
      }
      update({ active: current, fix: undefined })
      if (event === 'depart') {
        progress('Checking the remaining drive…')
        await refreshTrip(current, 'refresh')
      }
    })
  }
  const historyOpen = async () => {
    setHistory((await api<{ items: HistoryItem[] }>('history')).items)
    show('history')
  }
  function forgetActive() {
    if (!active) return
    consent(false)
    update({ active: { ...active, trip: { ...active.trip, saveHistory: false } } })
  }
  const target = choice?.w.draft.plan.stops.find((s) => s.slot === choice.slot)
  const nearby = target && isNearbyEnd(target)
  const local = target?.kind === 'venue' && live ? localHint(target.query) : undefined
  const correction =
    target?.kind === 'address' && choice?.choices.some((v) => isAddressCorrection(target.query, v))
  const corridor =
    target?.slot === 'end' &&
    p.stops
      .slice(1, -1)
      .some((s) => isCategory(s.kind) && !known[s.slot] && !nearbyPattern.test(s.query))
  const changeable = (s: Slot) =>
    !(
      active &&
      (s === 'start' ||
        s === 'end' ||
        active.trip.plan.stops.slice(0, visited + 1).some((t) => t.slot === s))
    )
  const canRetry =
    manual &&
    text.trim() &&
    p.stops[0]?.query.trim() &&
    (issue.code === 'AI_TIMEOUT' || issue.code === 'AI_UNAVAILABLE')
  const errorBox = error && (
    <div className="warning" role="alert">
      {error}
    </div>
  )
  const nextStop = shown.stops[visited + 1]
  const revisedTime = quote
    ? Math.ceil(
        (Math.max(Date.now() + quote.timing.driving + quote.timing.atStops, quote.timing.arrival) +
          300000) /
          300000,
      ) * 300000
    : 0
  const question = text
    .match(/[^.!?\n]{1,238}\?/g)
    ?.find((q) =>
      /park|space|stall|lift|elevator|washroom|restroom|toilet|hearing|service animal|entrance/i.test(q),
    )
  const guide = manual
    ? undefined
    : (question?.trim() ?? (/accessible parking/i.test(text) ? 'Accessible parking?' : undefined))
  const voiceStage: VoiceStage = choice
    ? 'choose'
    : view.stage === 'review'
      ? quote?.issues.length
        ? 'blocked'
        : active
          ? 'revision'
          : 'review'
      : view.stage === 'active'
        ? 'active'
        : active
          ? 'change'
          : p.stops[0]?.query.trim()
            ? 'plan'
            : 'origin'
  function prompt(): Cue | undefined {
    const warning = error || (view.stage === 'editor' ? hint : '')
    if (warning) {
      for (const cue of ['scope', 'warn', 'pause', 'limit'] as const)
        if (warning.startsWith(replies[cue])) return cue
      return error ? 'failed' : 'retry'
    }
    if (choice) return correction ? 'correction' : choice.choices.length ? 'needChoice' : 'empty'
    switch (voiceStage) {
      case 'origin':
        return 'needOrigin'
      case 'plan':
        return 'needPlan'
      case 'review':
        return 'needConfirm'
      case 'revision':
        return 'needRevision'
      case 'blocked':
        return 'blocked'
      default:
        return undefined
    }
  }
  async function admit() {
    if (journey) return journey
    admission.current ??= { payload: { voice: true }, key: crypto.randomUUID() }
    const pending = admission.current
    const a = await api<{ journey: string }>('journeys', pending.payload, { key: pending.key })
    if (admission.current === pending) {
      admission.current = null
      update({ journey: a.journey })
      void refresh()
    }
    return a.journey
  }
  async function apply(turn: Spoken) {
    if (busy || panel || locating || !journey) return false
    switch (turn.action) {
      case 'origin':
        if (voiceStage !== 'origin' || !turn.origin) return false
        revise(withOrigin(turn.origin))
        update({ manual: false, hint: '' })
        warn('')
        return true
      case 'request':
        if (
          !turn.words ||
          !['origin', 'plan', 'active', 'change'].includes(voiceStage) ||
          (voiceStage === 'origin' && !turn.origin)
        )
          return false
        await start(turn)
        return true
      case 'choose': {
        const v = choice?.choices[(turn.choice ?? 0) - 1]
        if (!v || correction) return false
        await choose(v)
        return true
      }
      case 'confirm':
        if (!['review', 'revision'].includes(voiceStage) || quote?.issues.length) return false
        await confirm()
        return true
      case 'discard':
        if (!active || !['change', 'revision'].includes(voiceStage)) return false
        await cancel()
        return true
      case 'widen':
        if (!choice || choice.wide || !(nearby || isCategory(target?.kind))) return false
        await run('Searching farther…', () => resolve(choice.w, true))
        return true
      default:
        return false
    }
  }
  // The stamp is ephemeral. Changing any consequence of a pending voice
  // command (including the optional history consent) invalidates it.
  const voice = useVoice(
    {
      stage: voiceStage,
      prompt: prompt(),
      admit,
      apply,
      started: !!journey,
      blocked: !!panel,
      busy: busy || locating,
      stamp: JSON.stringify([
        voiceStage,
        p,
        text,
        manual,
        save,
        fix,
        draft?.id,
        draft?.version,
        choice?.slot,
        choice?.choices.map((v) => v.seal),
        view.stage === 'review' && view.quote.id,
        active?.trip.revision,
      ]),
    },
    !!session.voiceEnabled,
    session.validation,
  )
  return (
    <main className="app">
      <header className="bar">
        <Brand />
        <div className="actions">
          {voice.button}
          <button disabled={busy} onClick={() => void run('Opening history…', historyOpen)}>
            <History />
            <span>History</span>
          </button>
          <button disabled={busy} onClick={() => show('evaluation')}>
            <ChartNoAxesColumn />
            <span>Evaluation</span>
          </button>
          <button disabled={busy} onClick={() => show('privacy')}>
            <ShieldCheck />
            <span>Privacy</span>
          </button>
        </div>
      </header>
      {voice.strip}
      {session.validation && (
        <div className="test-band">Release check · Live providers · Separate test starts</div>
      )}
      {session.synthetic && (
        <div className="test-band">
          Test mode · Synthetic places and travel times · AI {session.aiEnabled ? 'fixture' : 'off'}
        </div>
      )}
      {(w?.simulated || active?.simulated || nav.mode === 'replay') && (
        <div className="test-band">
          Simulated location · {live ? 'Google route estimate' : 'Synthetic route'}
        </div>
      )}
      <div className={'workspace sheet-' + sheet}>
        <MapPane
          key={journey ?? 'home'}
          journey={draft || active ? journey : undefined}
          pins={pins}
          loc={nav.weak?.point ?? nav.fix ?? (initialFix ? undefined : w?.fix)}
          estimate={nav.weak ?? (!nav.fix ? approximate : undefined)}
          drive={quote?.drive ?? active?.quote.drive}
          prior={view.stage === 'review' ? active?.quote.drive : undefined}
          select={choose}
        />
        <section className="itinerary" aria-label="Itinerary">
          <div className="grab">
            <button
              disabled={sheet === 0}
              aria-label="Show more map"
              onClick={() => setSheet(sheet === 2 ? 1 : 0)}
            >
              <ChevronDown size={20} />
            </button>
            <button type="button" className="sheet-toggle" onClick={() => setSheet(sheet === 1 ? 0 : 1)}>
              {sheet === 0 ? 'Open itinerary' : sheet === 2 ? 'Show map and trip' : 'Trip planner'}
            </button>
            <button
              disabled={sheet === 2}
              aria-label="Show more itinerary"
              onClick={() => setSheet(sheet === 0 ? 1 : 2)}
            >
              <ChevronUp size={20} />
            </button>
          </div>
          {view.stage !== 'editor' && error && (
            <div className="itinerary-error">
              {errorBox}
              <button className="text-btn" onClick={() => warn('')}>
                Dismiss
              </button>
            </div>
          )}
          <div ref={scroll} className="scroll">
            {view.stage === 'editor' ? (
              <Editor
                session={session}
                manual={manual}
                setManual={(v) => {
                  update({ manual: v })
                  warn('')
                }}
                p={p}
                setPlan={revise}
                text={text}
                setText={(v) => update({ text: v })}
                onLocate={() => (estimate ? startLocation() : show('consent'))}
                estimate={initialFix}
                locating={locating}
                shared={!!fix && p.stops[0]?.kind === 'gps'}
                busy={busy}
                status={status}
                submit={() => void start()}
                active={!!active}
                visited={visited}
                started={!!journey}
                warning={error || hint}
                retry={canRetry ? () => void start(undefined, true) : undefined}
                reset={() => (active ? void cancel() : show('reset'))}
              />
            ) : (
              <div className="stack trip-view" aria-busy={busy}>
                {view.stage !== 'active' && (
                  <button disabled={busy} className="text-btn" onClick={() => toEditor()}>
                    <ArrowLeft size={16} />
                    Edit addresses
                  </button>
                )}
                {view.stage === 'lookup' && target && (
                  <>
                    <div className="eyebrow">
                      Stop {p.stops.findIndex((s) => s.slot === view.slot) + 1} of {p.stops.length}
                    </div>
                    <h1>
                      {correction
                        ? 'Did you mean…?'
                        : view.slot === 'start'
                          ? 'Where are you starting?'
                          : nearby
                            ? 'Choose a place nearby'
                            : titleFor(target.query)}
                    </h1>
                    {correction ? (
                      <div className="place-search">
                        <small>You entered</small>
                        <strong>{target.query}</strong>
                        <p>
                          Check the street and house number. Choose a match below or edit the address.
                        </p>
                      </div>
                    ) : nearby ? (
                      <div className="place-search">
                        <small>{view.wide ? 'Wider search' : 'Searching near your start'}</small>
                        <strong>{searchPhrase(target.query)}</strong>
                        <p>Matches are ordered by straight-line distance. Driving times may differ.</p>
                      </div>
                    ) : (
                      <p>
                        {view.wide
                          ? 'Wider search area'
                          : corridor
                            ? 'Choose the destination first so we can find stops along your route. Your visit order stays the same.'
                            : target.kind === 'address'
                              ? 'Check the street and locality.'
                              : isCategory(target.kind)
                                ? 'Choose a stop to check the actual drive.'
                                : 'Choose a verified location to continue.'}
                      </p>
                    )}
                    {local && (
                      <p className="footnote">
                        Searching for{' '}
                        <a target="_blank" rel="noreferrer" href={local.source}>
                          {local.term}
                        </a>
                        . Choose a different name in Addresses if needed.
                      </p>
                    )}
                    {live && /^(?:the )?pippy park$/i.test(target.query) && (
                      <p className="footnote">
                        Pippy Park has multiple access points. Check the site and street before choosing.
                      </p>
                    )}
                    {isCategory(target.kind) &&
                      (/\b(nearest|closest|nearby)\b/i.test(target.query) ||
                        p.stops.at(-1)?.kind === 'return' ||
                        view.wide) && (
                        <p className="footnote">
                          Closest matches returned, ordered by straight-line distance from the previous
                          stop.
                        </p>
                      )}
                    <fieldset disabled={busy}>
                      <Results
                        voice={voice.listening && !correction}
                        choices={view.choices}
                        live={live}
                        choose={choose}
                        canMore={(!!nearby || isCategory(target.kind)) && !view.wide}
                        more={() => void run('Searching farther…', () => resolve(view.w, true))}
                      />
                    </fieldset>
                    {busy && (
                      <div role="status" className="busy">
                        <LoaderCircle className="spin" size={17} />
                        {status}
                      </div>
                    )}
                    <RouteList
                      p={p}
                      estimate={initialFix}
                      selected={view.w.selected}
                      focus={view.slot}
                      live={live}
                    />
                    {text && (
                      <details>
                        <summary>Trip request</summary>
                        <p>{text}</p>
                      </details>
                    )}
                  </>
                )}
                {view.stage === 'review' && view.w.reason && (
                  <div className="warning">
                    {view.w.reason === 'reroute'
                      ? 'Sustained deviation detected.'
                      : view.w.fix
                        ? 'Updated from the latest position.'
                        : 'Updated from the completed stop.'}{' '}
                    Review the route through your remaining stops before applying it.
                  </div>
                )}
                {quote && (
                  <>
                    {w?.comparison && (
                      <p className="comparison" role="status">
                        {w.comparison} · awaiting your approval
                      </p>
                    )}
                    <Summary
                      openGuide={openGuide}
                      quote={quote}
                      plan={shown}
                      previous={view.stage === 'review' ? active?.quote : undefined}
                      visited={visited}
                      active={view.stage === 'active'}
                    />
                    {view.stage === 'review' && view.w.matches && known.end && (
                      <div className="place-search">
                        <small>
                          {view.w.matches.choices[0]?.id === known.end.id
                            ? 'Closest returned match'
                            : 'Selected match'}{' '}
                          · {searchPhrase(shown.stops.at(-1)!.query)}
                        </small>
                        <strong>{known.end.name}</strong>
                        <p>
                          Ranked by straight-line distance from your start. Check the route before you
                          go.
                        </p>
                        {(view.w.matches.choices.length > 1 || !view.w.matches.wide) && (
                          <button
                            type="button"
                            disabled={busy}
                            className="text-btn"
                            onClick={() => changePlace('end')}
                          >
                            View other places
                          </button>
                        )}
                      </div>
                    )}
                    {view.stage === 'active' && active && (
                      <NavigationControls
                        nav={nav}
                        stopped={active.trip.phase === 'stopped'}
                        refresh={() => {
                          if (nav.fix) reroute('refresh', nav.fix, nav.mode === 'replay')
                        }}
                      />
                    )}
                    {view.stage === 'review' && quote.issues.some((x) => x.reason === 'deadline') && (
                      <div className="recovery">
                        <strong>Compare another plan</strong>
                        <p>
                          Keep all stops with a later deadline, or try a shorter trip at the original
                          time. We’ll recalculate before you decide.
                        </p>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() =>
                            compare(
                              { ...shown, deadline: revisedTime },
                              'Deadline moved to ' + clock(revisedTime),
                            )
                          }
                        >
                          Try {shown.strict ? 'before' : 'by'} {clock(revisedTime)}
                        </button>
                        {(shown.stops.length > 3 || shown.stops.at(-1)?.kind !== 'return') &&
                          shown.stops.slice(visited + 1, -1).map((s) => (
                            <button
                              key={s.slot}
                              className="text-btn"
                              disabled={busy}
                              onClick={() => omit(s.slot)}
                            >
                              Compare without {known[s.slot]?.name ?? s.query}
                            </button>
                          ))}
                      </div>
                    )}
                    <RouteList
                      p={shown}
                      selected={known}
                      estimate={initialFix}
                      live={live}
                      visited={visited}
                      arrivals={quote.timing.arrivals}
                      roadLegs={live ? quote.drive.legs : undefined}
                      legs={view.stage === 'review' ? quote.drive.legs : undefined}
                      change={view.stage === 'review' && !busy ? changePlace : undefined}
                    />
                    {view.stage === 'review' && (
                      <>
                        {text && !view.w.reason && (
                          <details>
                            <summary>Original request</summary>
                            <p>{text}</p>
                          </details>
                        )}
                        {active && (
                          <details open>
                            <summary>Current trip · unchanged until you approve</summary>
                            <RouteList p={active.trip.plan} selected={active.selected} live={live} />
                          </details>
                        )}
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={save}
                            onChange={(e) => consent(e.target.checked)}
                          />
                          Save trip in this browser’s history for up to 7 days
                        </label>
                        <div className="row spaced">
                          <button
                            className="text-btn"
                            disabled={busy}
                            onClick={() => void run('Refreshing…', () => resolve(view.w))}
                          >
                            <RefreshCcw size={15} />
                            Refresh route
                          </button>
                          {active && (
                            <button
                              disabled={busy}
                              className="text-btn"
                              onClick={() => {
                                if (view.w.reason === 'reroute')
                                  void cancel().then(() =>
                                    warn('Off course. Your existing route is unchanged.'),
                                  )
                                else void cancel()
                              }}
                            >
                              Keep current trip
                            </button>
                          )}
                        </div>
                      </>
                    )}
                    {view.stage === 'active' && active && (
                      <>
                        {busy && (
                          <div role="status" className="busy">
                            <LoaderCircle className="spin" size={16} />
                            {status}
                          </div>
                        )}

                        <div className="row spaced">
                          <button disabled={busy} className="text-btn" onClick={() => toEditor()}>
                            Edit addresses
                          </button>
                        </div>
                        {active.trip.phase === 'active' &&
                          (shown.stops.length > 3 || shown.stops.at(-1)?.kind !== 'return') &&
                          nextStop &&
                          nextStop.slot !== 'end' && (
                            <button
                              className="text-btn"
                              disabled={busy}
                              onClick={() => omit(nextStop.slot)}
                            >
                              Review skipping {known[nextStop.slot]?.name ?? nextStop.query}
                            </button>
                          )}
                        {visited < p.stops.length - 2 || active.trip.phase === 'stopped' ? (
                          <button
                            disabled={busy}
                            className="secondary"
                            onClick={() =>
                              progressTrip(active.trip.phase === 'stopped' ? 'depart' : 'arrive')
                            }
                          >
                            {active.trip.phase === 'stopped'
                              ? 'Continue after stop'
                              : 'I’ve arrived at stop ' + (visited + 2)}
                          </button>
                        ) : null}
                      </>
                    )}
                    {((view.stage === 'review' && view.w.draft) || active) && (
                      <ArrivalGuide
                        key={shown.stops.map((s) => s.slot + '-' + known[s.slot]?.id).join('|')}
                        target={view.stage === 'review' ? view.w.draft : active!.trip}
                        selected={known}
                        manual={manual}
                        initial={guide}
                      />
                    )}
                    <details>
                      <summary>How this was planned</summary>
                      <p>
                        {manual ? 'Address entry' : 'Trip interpretation'} · {quote.drive.source}. Each
                        stop stays in your chosen order. Stop durations are editable assumptions. The
                        estimate adds them to the driving time and cannot predict delays while stopped.
                      </p>
                    </details>
                  </>
                )}
              </div>
            )}
          </div>
          {view.stage === 'lookup' && !active && (
            <div className="sticky">
              <button className="cancel-trip" disabled={busy} onClick={() => show('reset')}>
                Cancel trip
              </button>
            </div>
          )}
          {view.stage === 'active' && (
            <div className="sticky trip-actions">
              <button className="cancel-trip" disabled={busy} onClick={() => show('finish')}>
                Cancel trip
              </button>
              <Primary busy={busy} onClick={() => toEditor(false)}>
                {busy ? status : 'Change trip'}
              </Primary>
            </div>
          )}
          {view.stage === 'review' && (
            <div className={active ? 'sticky' : 'sticky trip-actions'}>
              {!active && (
                <button className="cancel-trip" disabled={busy} onClick={() => show('reset')}>
                  Cancel trip
                </button>
              )}
              {quote!.issues.length ? (
                <Primary onClick={() => toEditor()} busy={busy}>
                  {busy ? status : 'Resolve requirements'}
                </Primary>
              ) : (
                <Primary busy={busy} onClick={confirm}>
                  {busy ? status : active ? 'Apply change' : 'Start trip'}
                </Primary>
              )}
            </div>
          )}
        </section>
      </div>
      {panel === 'consent' && (
        <Panel title="Use your location?" close={() => show(undefined)}>
          <p>
            Your device can estimate your starting point and refine it for up to 12 seconds. When you
            plan, we’ll use that point for the route. You can review it before starting. We don’t save a
            GPS trail.
          </p>
          <Primary onClick={startLocation}>Request location</Primary>
        </Panel>
      )}
      {panel === 'reset' && (
        <Panel title="Cancel this trip?" close={() => show(undefined)}>
          <p>This will close the plan and clear your stops. The start has already been counted.</p>
          <div className="trip-actions">
            <button className="secondary" onClick={() => show(undefined)}>
              Keep planning
            </button>
            <button
              className="cancel-trip confirm-cancel"
              disabled={busy}
              onClick={() => {
                show(undefined)
                void cancel()
              }}
            >
              Cancel trip
            </button>
          </div>
        </Panel>
      )}
      {panel === 'finish' && (
        <Panel title="Cancel this trip?" close={() => show(undefined)}>
          <p>
            Tracking will stop and the active route will close.{' '}
            {active?.trip.saveHistory
              ? 'Your saved itinerary will stay in history.'
              : 'This trip won’t be saved.'}
          </p>
          <div className="trip-actions">
            <button className="secondary" onClick={() => show(undefined)}>
              Keep trip
            </button>
            <button
              className="cancel-trip confirm-cancel"
              disabled={busy}
              onClick={() => progressTrip('finish')}
            >
              Cancel trip
            </button>
          </div>
        </Panel>
      )}
      {panel === 'history' && (
        <Panel title="Trip history" close={() => show(undefined)}>
          <p>Only trips you saved in this browser. Opening history uses no trip starts.</p>
          {!history.length ? (
            <div className="empty">
              <Clock3 />
              No saved trips
            </div>
          ) : (
            history.map((h) => (
              <div className="saved" key={h.id}>
                <div className="row spaced">
                  <strong>{h.stops.at(-1)?.query}</strong>
                  <button
                    disabled={busy}
                    className="icon"
                    aria-label="Delete saved trip"
                    onClick={() =>
                      void run('Deleting…', async () => {
                        await api('history/' + h.id, { erase: true }, { method: 'DELETE' })
                        if (h.journey === journey) forgetActive()
                        await historyOpen()
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
                <small>
                  {clock(asLocal(Date.parse(h.saved)).toMillis())} · {h.stops.length - 2} stops
                </small>
                <details>
                  <summary>Saved entries</summary>
                  <ol>
                    {h.stops.map((s) => (
                      <li key={s.slot}>{s.query}</li>
                    ))}
                  </ol>
                </details>
                {!journey && (
                  <button
                    className="text-btn"
                    onClick={() => {
                      update({
                        p: {
                          ...emptyPlan(),
                          stops: h.stops.map((s) => (s.kind === 'gps' ? inputStop('start', '') : s)),
                        },
                        manual: true,
                      })
                      show(undefined)
                    }}
                  >
                    <MapPin size={16} />
                    Use these stops
                  </button>
                )}
              </div>
            ))
          )}
          {!!history.length && (
            <button
              disabled={busy}
              className="secondary"
              onClick={() =>
                void run('Clearing…', async () => {
                  await api('history', { erase: true }, { method: 'DELETE' })
                  forgetActive()
                  await historyOpen()
                })
              }
            >
              Clear history
            </button>
          )}
          {errorBox}
        </Panel>
      )}
      {panel === 'privacy' && (
        <Panel title="Privacy controls" close={() => show(undefined)}>
          <p>
            Your session expires {clock(Date.parse(session.expires))}. Location estimates are used for
            routing. Foreground tracking requires a separate tap.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={session.saveHistory}
              onChange={(e) => {
                const value = e.target.checked
                void run('Saving…', async () => {
                  await api('preferences', { saveHistory: value }, { method: 'PATCH' })
                  consent(value)
                  await refresh()
                })
              }}
            />
            Select “Save trip” by default on this browser
          </label>
          <p>
            Changing this preference leaves existing history intact. You can delete saved trips in
            History.
          </p>
          <LegalLinks />
          <button className="secondary danger" onClick={() => show('erase')}>
            Erase this session
          </button>
          {errorBox}
        </Panel>
      )}
      {panel === 'erase' && (
        <Panel title="Erase this session?" close={() => show(undefined)}>
          <p>
            This ends your trip and permanently removes your history and preferences. Shared usage
            counters remain.
          </p>
          <Primary
            busy={busy}
            onClick={() =>
              void run('Erasing…', async () => {
                await api('me', { erase: true }, { method: 'DELETE' })
                logout()
              })
            }
          >
            Erase and sign out
          </Primary>
          {errorBox}
        </Panel>
      )}
      {panel === 'evaluation' && <Evaluation close={() => show(undefined)} />}
    </main>
  )
}
