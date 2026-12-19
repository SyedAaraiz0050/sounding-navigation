import { inRegion, type Point } from '../domain/trip'

// Starting a journey and detecting a deviation are different decisions. A
// position that can locate a neighbourhood must never trigger an automatic turn.
export type StartEstimate = { point: Point; radius: number | null; at: number; nearAddress?: string }
export type LocationIssue = 'denied' | 'outside' | 'unavailable'
export function accuracyText(radius: number | null) {
  if (radius === null) return 'Approximate position'
  const scale = radius < 1000 ? Math.ceil(radius) + ' m' : Math.ceil(radius / 100) / 10 + ' km'
  return 'Estimated accuracy · ' + scale
}
export function startEstimate(
  position: GeolocationPosition,
  now = Date.now(),
): StartEstimate | Exclude<LocationIssue, 'denied'> {
  const { latitude: lat, longitude: lng, accuracy } = position.coords
  const point = { lat, lng },
    at = position.timestamp
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Number.isFinite(at) ||
    at > now + 2000 ||
    now - at > 120000
  )
    return 'unavailable'
  if (!inRegion(point)) return 'outside'
  return { point, radius: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null, at }
}

// A tap permits one bounded foreground acquisition. The first usable result
// unblocks the form immediately. Refine a coarse estimate while the user types,
// then freeze it before the first search so the route cannot silently move.
export function locateStart(
  geo: Geolocation,
  receive: (value: StartEstimate, first: boolean) => void,
  fail: (issue: LocationIssue) => void,
) {
  let closed = false,
    best: StartEstimate | undefined,
    watch: number | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    closed = true
    if (watch !== undefined) {
      geo.clearWatch(watch)
      watch = undefined
    }
    if (timer !== undefined) clearTimeout(timer)
  }
  function unable(issue: LocationIssue) {
    if (closed) return
    stop()
    if (!best || issue === 'denied') fail(issue)
  }
  function improve(pos: GeolocationPosition) {
    if (closed || !best) return
    const next = startEstimate(pos)
    if (
      typeof next === 'string' ||
      next.at < best.at ||
      !next.radius ||
      next.radius >= (best.radius ?? Infinity)
    )
      return
    best = next
    receive(next, false)
    if (next.radius <= 25) stop()
  }
  function acquire(precise: boolean) {
    if (closed) return
    const fallback = (err?: GeolocationPositionError) => {
      if (closed) return
      if (err?.code === 1) unable('denied')
      else if (precise) acquire(false)
      else unable('unavailable')
    }
    try {
      geo.getCurrentPosition(
        (pos) => {
          if (closed) return
          const current = startEstimate(pos)
          if (current === 'outside') {
            unable('outside')
            return
          }
          if (current === 'unavailable') {
            fallback()
            return
          }
          best = current
          receive(current, true)
          if (closed || (current.radius !== null && current.radius <= 25) || !geo.watchPosition) {
            stop()
            return
          }
          timer = setTimeout(stop, 12000)
          try {
            watch = geo.watchPosition(improve, (e) => (e.code === 1 ? unable('denied') : stop()), {
              enableHighAccuracy: true,
              maximumAge: 0,
              timeout: 12000,
            })
            if (closed) stop()
          } catch {
            stop()
          }
        },
        fallback,
        {
          enableHighAccuracy: precise,
          timeout: precise ? 7500 : 3500,
          maximumAge: precise ? 0 : 120000,
        },
      )
    } catch {
      fallback()
    }
  }
  acquire(true)
  return stop
}
