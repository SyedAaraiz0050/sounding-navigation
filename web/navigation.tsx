import { useEffect, useRef, useState } from 'react'
import { LocateFixed, Navigation, Pause, Play } from 'lucide-react'
import {
  estimate,
  initialTracking,
  replay,
  routeIndex,
  track,
  type Fix,
  type Signal,
} from '../domain/navigation'
import { accuracyText, type StartEstimate } from './location'
import type { Quote, Trip, Point } from '../domain/trip'

type Mode = 'gps' | 'replay' | 'off'
export interface Source {
  watch(emit: (p: Fix) => void, fail: (denied: boolean) => void, retrying?: () => void): () => void
}
export const device: Source = {
  watch(emit, fail, retrying) {
    if (!navigator.geolocation || !isSecureContext) {
      fail(false)
      return () => {}
    }
    const geo = navigator.geolocation
    let watch: number | undefined,
      timer: number | undefined,
      generation = 0,
      backoff = 3000
    function stop() {
      generation++
      if (timer !== undefined) window.clearTimeout(timer)
      if (watch !== undefined) geo.clearWatch(watch)
      watch = timer = undefined
    }
    function listen() {
      stop()
      const current = generation
      try {
        const id = geo.watchPosition(
          (p) => {
            if (current !== generation) return
            if (timer !== undefined) window.clearTimeout(timer)
            timer = undefined
            backoff = 3000
            emit({
              lat: p.coords.latitude,
              lng: p.coords.longitude,
              accuracy: p.coords.accuracy,
              at: p.timestamp,
            })
          },
          (e) => {
            if (current !== generation) return
            if (e.code === 1) {
              stop()
              fail(true)
              return
            }
            // A provider or timeout error can recover on the same watch. Only
            // replace it when it remains silent, with one bounded retry at a time.
            if (timer !== undefined) return
            retrying?.()
            timer = window.setTimeout(() => {
              if (current === generation) listen()
            }, backoff)
            backoff = Math.min(30000, backoff * 2)
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
        )
        if (current === generation) watch = id
        else geo.clearWatch(id)
      } catch (e) {
        stop()
        fail(e instanceof DOMException && e.name === 'SecurityError')
      }
    }
    listen()
    return stop
  },
}
export function recorded(line: Point[]): Source {
  return {
    watch(emit) {
      const times = replay(line).map((p, i) =>
        setTimeout(() => emit({ ...p, at: Date.now() }), i * 4100),
      )
      return () => times.forEach(clearTimeout)
    },
  }
}
const label: Record<Signal, string> = {
  waiting: 'Trip active · Locating you',
  weak: 'Approximate location · Trip active',
  stale: 'Trip active · Updating location',
  jump: 'Trip active · Checking a location change',
  checking: 'Checking a possible deviation',
  off_course: 'Off course · last route may be stale',
  on_route: 'On route',
  near_stop: 'Near the next stop',
}
export type ChangeReason = 'refresh' | 'reroute'
type Options = { quote: Quote; trip: Trip }
export function useNavigation(
  active: Options | undefined,
  enabled: boolean,
  onRequest: (reason: ChangeReason, fix: Point, simulated: boolean) => void,
) {
  const [mode, setMode] = useState<Mode>('off'),
    [notice, notify] = useState(''),
    [now, tick] = useState(Date.now),
    [sample, set] = useState(() => initialTracking(Date.now()))
  const [coarse, display] = useState<StartEstimate>()
  const [retrying, retry] = useState(false)
  const [visible, show] = useState(!document.hidden)
  const request = useRef(onRequest)
  request.current = onRequest
  const q = active?.quote,
    trip = active?.trip
  const prev = useRef(initialTracking(Date.now()))
  const reacquire = useRef(false)
  function change(m: Mode) {
    setMode(m)
    notify('')
    display(undefined)
    retry(false)
    reacquire.current = false
    set((prev.current = initialTracking(Date.now())))
  }
  useEffect(() => {
    const onVisibility = () => {
      show(!document.hidden)
      if (document.hidden && mode !== 'off') {
        notify('Paused in the background. The estimate may be stale.')
        reacquire.current = true
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [mode])
  useEffect(() => {
    display(undefined)
    if (!active) {
      change('off')
      return
    }
    set((prev.current = initialTracking(Date.now())))
    tick(Date.now())
    const timer = setInterval(() => tick(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [q?.id, trip?.revision])
  useEffect(() => {
    if (!q || !enabled || !visible || mode === 'off' || trip?.phase === 'stopped') return
    const index = routeIndex(q.drive.legs[0]!.line)
    const source = mode === 'replay' ? recorded(index.line) : device
    let live = true
    const stop = source.watch(
      (fix) => {
        if (!live || document.hidden) return
        retry(false)
        const event = track(prev.current, fix, index)
        prev.current = event.state
        set(event.state)
        tick(Date.now())
        if (!event.accepted) {
          // The same point can be suitable to display yet too uncertain to infer
          // progress. Keep it separate from the accepted navigation sample.
          if (event.state.signal === 'weak') {
            notify('')
            display({
              point: { lat: fix.lat, lng: fix.lng },
              radius: fix.accuracy > 0 && Number.isFinite(fix.accuracy) ? fix.accuracy : null,
              at: fix.at,
            })
          }
          return
        }
        display(undefined)
        notify('')
        const kind = event.request ?? (reacquire.current && mode === 'gps' ? 'refresh' : undefined)
        reacquire.current = false
        if (kind) request.current(kind, { lat: fix.lat, lng: fix.lng }, mode === 'replay')
      },
      (denied) => {
        if (!live) return
        change('off')
        notify(
          denied
            ? 'Location is blocked. The reviewed route is still available.'
            : 'Location unavailable. Keep the route or try again.',
        )
      },
      () => {
        if (live && !document.hidden) retry(true)
      },
    )
    return () => {
      live = false
      stop()
    }
  }, [q?.id, trip?.revision, enabled, visible, mode])
  const running = enabled && mode !== 'off' && visible
  const timing =
    q && trip && (running || trip.phase === 'stopped') ? estimate(q, trip, sample.progress, now) : q
  const weak = running && coarse && now - coarse.at <= 60000 ? coarse : undefined
  const current =
    running &&
    !retrying &&
    !weak &&
    sample.last &&
    now - sample.last.at <= 15000 &&
    !['weak', 'stale', 'jump'].includes(sample.signal)
      ? sample.last
      : undefined
  return {
    mode,
    notice,
    change,
    sample,
    timing,
    weak,
    retrying,
    fix: current ? { lat: current.lat, lng: current.lng } : undefined,
  }
}
export function NavigationControls({
  nav,
  stopped,
  refresh,
}: {
  nav: ReturnType<typeof useNavigation>
  stopped: boolean
  refresh: () => void
}) {
  const { mode, sample, notice, change } = nav
  return (
    <section className="nav-state">
      {notice && (
        <div className="warning" role="status">
          {notice}
        </div>
      )}
      {stopped ? (
        <strong>At stop · dwell in progress</strong>
      ) : mode === 'off' ? (
        <>
          <div className="row spaced">
            <strong>Follow this trip</strong>
            <button className="text-btn" onClick={() => change('gps')}>
              <Navigation size={16} />
              Start GPS
            </button>
          </div>
          <small>
            Uses your device location while Sounding is visible. Use while parked or as a passenger.
          </small>
          <div className="demo-drive">
            <strong>Trying this on a laptop?</strong>
            <p>
              See a simulated departure and a missed turn. Review a new route in about 25 seconds,
              without moving or sharing your location.
            </p>
            <button className="secondary" onClick={() => change('replay')}>
              <Play size={15} />
              Preview drive
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row spaced">
            <strong>{mode === 'gps' ? 'Foreground GPS' : 'Simulated GPS'}</strong>
            <button className="text-btn" onClick={() => change('off')}>
              <Pause size={15} />
              Stop tracking
            </button>
          </div>
          {mode === 'replay' && (
            <div className="replay-track">
              <div aria-hidden="true">
                <i />
              </div>
              <small>Simulated motion · A missed turn will trigger a route check.</small>
            </div>
          )}
          <div role="status">
            {nav.retrying
              ? 'Trip active · Reconnecting to location'
              : nav.weak
                ? label.weak
                : (sample.last && !nav.fix) || sample.signal === 'weak'
                  ? label.stale
                  : label[sample.signal]}
          </div>
          {nav.weak ? (
            <small>
              {accuracyText(nav.weak.radius)} · Your route stays in place until tracking is precise
              enough.
            </small>
          ) : nav.fix ? (
            <small>
              {Math.round(sample.progress)} m along current leg · Estimated between route updates
            </small>
          ) : null}
          {mode === 'gps' && nav.weak && (
            <button className="text-btn" onClick={() => change('replay')}>
              <Play size={15} />
              Preview drive with simulated movement
            </button>
          )}
          {nav.fix && (
            <button className="text-btn" onClick={refresh}>
              <LocateFixed size={15} />
              Refresh from this fix
            </button>
          )}
        </>
      )}
    </section>
  )
}
