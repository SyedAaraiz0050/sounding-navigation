import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Crosshair, MapPinOff, Plus, Minus, RefreshCw } from 'lucide-react'
import type { Candidate, Drive, Point } from '../domain/trip'
import type { StartEstimate } from './location'
import { api, Problem, explain } from './api'
type Setup = { source: Drive['source']; key?: string; mapId?: string }
export type Pin = { point: Point; label: string; name: string; choice?: Candidate; finish?: boolean }
type Props = {
  journey?: string
  pins: Pin[]
  drive?: Drive
  prior?: Drive
  loc?: Point
  estimate?: StartEstimate
  select: (p: Candidate) => void
}
// Deduplicate a remount without retaining a list of past journey IDs.
let pending: { id: string; setup: Promise<Setup> } | undefined
function load(journey: string) {
  if (pending?.id !== journey)
    pending = { id: journey, setup: api<Setup>('journeys/' + journey + '/map', {}) }
  return pending.setup
}
export function Overview({ children }: { children?: ReactNode }) {
  return (
    <section className="overview" aria-label="St. John’s area overview">
      <div
        className="atlas"
        role="img"
        aria-label="St. John’s, Newfoundland, and the harbour. City overview only."
      />
      {children}
      <a
        className="carto"
        href="https://www.openstreetmap.org/copyright"
        rel="noreferrer"
        target="_blank"
      >
        © OpenStreetMap contributors
      </a>
    </section>
  )
}
function Synthetic({ pins, drive, prior, loc, select }: Props) {
  const all = [
    ...pins.map((p) => p.point),
    ...(drive?.legs.flatMap((l) => l.line) ?? []),
    ...(prior?.legs.flatMap((l) => l.line) ?? []),
    ...(loc ? [loc] : []),
  ]
  const lo = Math.min(...all.map((p) => p.lng)),
    hi = Math.max(...all.map((p) => p.lng)),
    b = Math.max(...all.map((p) => p.lat)),
    a = Math.min(...all.map((p) => p.lat))
  const dx = Math.max(hi - lo, 0.02),
    dy = Math.max(b - a, 0.02)
  const xy = (p: Point) =>
    [50 + ((p.lng - (hi + lo) / 2) * 74) / dx, 50 - ((p.lat - (a + b) / 2) * 69) / dy] as const
  return (
    <div className="synthetic" aria-label="Synthetic provider geometry" data-testid="synthetic-map">
      <svg
        aria-hidden="true"
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        {[prior, drive, drive].map((d, i) =>
          d?.legs.map((l, k) => (
            <polyline
              key={i + '-' + k}
              points={l.line.map((p) => xy(p).join(',')).join(' ')}
              fill="none"
              vectorEffect="non-scaling-stroke"
              stroke={['#667e88', 'white', '#184ac4'][i]}
              strokeWidth={[4, 10, 5][i]}
              strokeLinejoin="round"
              strokeDasharray={i === 0 ? '6 7' : undefined}
            />
          )),
        )}
      </svg>
      {pins.map((p, i) => (
        <button
          type="button"
          tabIndex={p.choice ? 0 : -1}
          key={i}
          aria-label={p.name}
          className={'pin ' + (p.choice ? 'choice' : p.finish ? 'finish' : '')}
          style={{ left: xy(p.point)[0] + '%', top: xy(p.point)[1] + '%' }}
          onClick={() => p.choice && select(p.choice)}
        >
          {p.label}
        </button>
      ))}
      {loc && <span className="fix" style={{ left: xy(loc)[0] + '%', top: xy(loc)[1] + '%' }} />}
      <span className="fixture-credit">Synthetic test locations · No live roads</span>
    </div>
  )
}
type Runtime = { map: google.maps.Map; marker: typeof google.maps.marker.AdvancedMarkerElement }
let configured = false
let sdk: Promise<[google.maps.MapsLibrary, google.maps.MarkerLibrary]> | undefined
function Google({
  setup,
  pins,
  drive,
  prior,
  loc,
  estimate,
  select,
  fail,
}: Props & { setup: Setup; fail: () => void }) {
  const host = useRef<HTMLDivElement>(null),
    [runtime, setRuntime] = useState<Runtime>(),
    [center, setCenter] = useState(0)
  const choose = useRef(select)
  choose.current = select
  const onError = useRef(fail)
  onError.current = fail
  useEffect(() => {
    let live = true
    Object.assign(window, { gm_authFailure: () => onError.current() })
    const timeout = setTimeout(() => {
      if (live) onError.current()
    }, 14000)
    async function initialize() {
      const { setOptions, importLibrary } = await import('@googlemaps/js-api-loader')
      if (!configured) {
        configured = true
        setOptions({
          key: setup.key,
          v: 'quarterly',
          language: 'en',
          region: 'CA',
          authReferrerPolicy: 'origin',
        })
      }
      if (!sdk)
        sdk = Promise.all([importLibrary('maps'), importLibrary('marker')]).catch((e) => {
          sdk = undefined
          throw e
        })
      const [maps, markers] = await sdk
      if (!live || !host.current) return
      const map = new maps.Map(host.current, {
        mapId: setup.mapId,
        disableDefaultUI: true,
        clickableIcons: false,
        gestureHandling: 'greedy',
        keyboardShortcuts: true,
        tilt: 0,
        zoom: 12,
        center: { lat: 47.56, lng: -52.72 },
      })
      google.maps.event.addListenerOnce(map, 'tilesloaded', () => clearTimeout(timeout))
      setRuntime({ map, marker: markers.AdvancedMarkerElement })
    }
    initialize().catch(() => {
      if (live) onError.current()
    })
    return () => {
      live = false
      clearTimeout(timeout)
      Reflect.deleteProperty(window, 'gm_authFailure')
    }
  }, [setup])
  // Fitting once at desktop size leaves endpoints off screen after rotating a
  // handset or expanding the itinerary. Ignore tiny browser chrome changes.
  useEffect(() => {
    const el = host.current
    if (!runtime || !el || typeof ResizeObserver === 'undefined') return
    let w = el.clientWidth,
      h = el.clientHeight
    const observer = new ResizeObserver(() => {
      if (el.clientWidth < 150 || el.clientHeight < 130) return
      if (Math.abs(w - el.clientWidth) < 40 && Math.abs(h - el.clientHeight) < 60) return
      w = el.clientWidth
      h = el.clientHeight
      setCenter((i) => i + 1)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [runtime])
  const points = pins
    .map((p) => [p.point.lat, p.point.lng, p.label, p.name, !!p.choice, p.finish].join(','))
    .join('|')
  const vals = useRef(pins)
  vals.current = pins
  useEffect(() => {
    if (!runtime) return
    const { map, marker: Marker } = runtime
    const bounds = new google.maps.LatLngBounds()
    const markers = vals.current.map((p) => {
      const el = document.createElement('span')
      el.className = 'pin gpin ' + (p.choice ? 'choice' : p.finish ? 'finish' : '')
      el.textContent = p.label
      const m = new Marker({ position: p.point, map, title: p.name, gmpClickable: !!p.choice })
      m.append(el)
      if (p.choice) m.addListener('click', () => choose.current(p.choice!))
      bounds.extend(p.point)
      return m
    })
    const lines = [prior, drive, drive].flatMap(
      (d, i) =>
        d?.legs.map((leg) => {
          const line = new google.maps.Polyline({
            map,
            path: leg.line,
            strokeColor: i === 1 ? '#ffffff' : '#184ac4',
            strokeOpacity: i === 0 ? 0 : 1,
            strokeWeight: i === 1 ? 10 : 5,
            zIndex: 10 + i,
            clickable: false,
            icons:
              i === 0
                ? [
                    {
                      icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, strokeColor: '#496477', scale: 3 },
                      offset: '0',
                      repeat: '13px',
                    },
                  ]
                : [],
          })
          leg.line.forEach((p) => bounds.extend(p))
          return line
        }) ?? [],
    )
    if (loc) bounds.extend(loc)
    if (!bounds.isEmpty()) {
      if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
        map.setCenter(bounds.getCenter())
        map.setZoom(14)
      } else {
        const small =
          (host.current?.clientWidth ?? 1000) < 560 || (host.current?.clientHeight ?? 800) < 360
        map.fitBounds(
          bounds,
          small
            ? { left: 32, right: 51, top: 32, bottom: 43 }
            : { left: 56, right: 74, top: 72, bottom: 58 },
        )
      }
    }
    return () => {
      markers.forEach((m) => {
        google.maps.event.clearInstanceListeners(m)
        m.map = null
      })
      lines.forEach((l) => l.setMap(null))
    }
  }, [runtime, points, drive, prior, center, !!loc])
  useEffect(() => {
    if (!runtime || !estimate?.radius) return
    const ring = new google.maps.Circle({
      map: runtime.map,
      center: estimate.point,
      radius: estimate.radius,
      strokeColor: '#245ad2',
      strokeWeight: 1.5,
      strokeOpacity: 0.55,
      fillColor: '#3875ec',
      fillOpacity: 0.09,
      clickable: false,
      zIndex: 1,
    })
    return () => ring.setMap(null)
  }, [runtime, estimate])
  useEffect(() => {
    if (!runtime || !loc) return
    const el = document.createElement('span')
    el.className = 'fix gfix'
    const marker = new runtime.marker({
      map: runtime.map,
      position: loc,
      title: estimate ? 'Approximate location' : 'Current location',
      zIndex: 99,
    })
    marker.append(el)
    return () => {
      marker.map = null
    }
  }, [runtime, loc, estimate])
  return (
    <>
      <div className="maphost" ref={host} />
      {runtime && (
        <div className="map-actions">
          <button aria-label="Recenter route" onClick={() => setCenter((i) => i + 1)}>
            <Crosshair />
          </button>
          <button
            aria-label="Zoom in"
            onClick={() => runtime.map.setZoom((runtime.map.getZoom() ?? 12) + 1)}
          >
            <Plus />
          </button>
          <button
            aria-label="Zoom out"
            onClick={() => runtime.map.setZoom((runtime.map.getZoom() ?? 12) - 1)}
          >
            <Minus />
          </button>
        </div>
      )}
    </>
  )
}
export function MapPane(props: Props) {
  const [setup, setSetup] = useState<Setup>(),
    [error, setError] = useState(''),
    [attempt, retry] = useState(0)
  const { journey } = props
  useEffect(() => {
    if (!journey) {
      pending = undefined
      return
    }
    let live = true
    load(journey)
      .then((s) => {
        if (live) setSetup(s)
      })
      .catch((e) => {
        if (live)
          setError(
            e instanceof Problem
              ? explain(e)
              : 'The map could not connect. Your itinerary is still here.',
          )
      })
    return () => {
      live = false
    }
  }, [journey, attempt])
  function tryAgain() {
    if (attempt >= 2 || !error) return
    pending = undefined
    setSetup(undefined)
    setError('')
    retry((n) => n + 1)
  }
  if (!journey) return <Overview />
  return (
    <section className="map-pane" aria-label="Trip map">
      {error ? (
        <div className="map-offline" role="status">
          <MapPinOff />
          <strong>Map unavailable</strong>
          <span>{error}</span>
          {attempt < 2 ? (
            <button onClick={tryAgain} className="text-btn">
              <RefreshCw size={16} />
              Retry map
            </button>
          ) : (
            <span>Continue with the itinerary or start a new trip later.</span>
          )}
        </div>
      ) : !setup ? (
        <div className="map-offline" role="status">
          Opening map…
        </div>
      ) : setup.source === 'Test fixture' ? (
        <Synthetic {...props} />
      ) : (
        <Google
          {...props}
          setup={setup}
          fail={() => setError('You can still review and choose your stops from the list.')}
        />
      )}
    </section>
  )
}
