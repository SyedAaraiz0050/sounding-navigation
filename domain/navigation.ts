import { inRegion, metres, calculate, type Point, type Quote, type Trip } from './trip'
export type Fix = Point & { accuracy: number; at: number }
export type Signal =
  'waiting' | 'weak' | 'stale' | 'jump' | 'on_route' | 'checking' | 'off_course' | 'near_stop'
export type Tracking = {
  last?: Fix
  progress: number
  signal: Signal
  awaySince: number | null
  strikes: number
  lastRouteTime: number
  lastRouteProgress: number
  coolUntil: number
}
export const initialTracking = (time: number): Tracking => ({
  progress: 0,
  signal: 'waiting',
  awaySince: null,
  strikes: 0,
  lastRouteTime: time,
  lastRouteProgress: 0,
  coolUntil: 0,
})
export type Event = { state: Tracking; request?: 'reroute' | 'refresh'; accepted: boolean }
export function project(p: Point, a: Point, b: Point) {
  const scale = Math.cos((p.lat * Math.PI) / 180)
  const dx = (b.lng - a.lng) * scale,
    dy = b.lat - a.lat
  const t = Math.max(
    0,
    Math.min(1, ((p.lng - a.lng) * scale * dx + (p.lat - a.lat) * dy) / (dx * dx + dy * dy || 1)),
  )
  const foot = { lat: a.lat + t * dy, lng: a.lng + t * (b.lng - a.lng) }
  return { t, distance: metres(p, foot) }
}
export function routeIndex(line: Point[]) {
  const length = [0]
  for (let i = 1; i < line.length; i++) length.push(length[i - 1]! + metres(line[i - 1]!, line[i]!))
  return { line, length, total: length.at(-1)! }
}
export function track(
  prev: Tracking,
  fix: Fix,
  route: ReturnType<typeof routeIndex>,
  now = Date.now(),
): Event {
  function skip(signal: Signal, reset = true): Event {
    return {
      state: reset ? { ...prev, signal, awaySince: null, strikes: 0 } : { ...prev, signal },
      accepted: false,
    }
  }
  if (
    !inRegion(fix) ||
    !Number.isFinite(fix.at) ||
    fix.at > now + 2000 ||
    now - fix.at > 15000 ||
    (prev.last && fix.at <= prev.last.at)
  )
    return skip('stale', false)
  if (!Number.isFinite(fix.accuracy) || fix.accuracy > 50 || fix.accuracy <= 0) return skip('weak')
  const dt = prev.last ? (fix.at - prev.last.at) / 1000 : 0
  if (prev.last && metres(prev.last, fix) > Math.max(95, dt * 55 + prev.last.accuracy + fix.accuracy))
    return skip('jump')
  let best = Infinity,
    offset = prev.progress
  const window = prev.last ? Math.max(140, dt * 55 + 80) : Math.min(600, route.total)
  for (let i = 1; i < route.line.length; i++) {
    const start = route.length[i - 1]!,
      end = route.length[i]!
    if (start > prev.progress + window) break
    if (end < prev.progress - 75) continue
    const { t, distance } = project(fix, route.line[i - 1]!, route.line[i]!)
    const candidate = start + t * (end - start)
    if (candidate < prev.progress - 75 || candidate > prev.progress + window) continue
    // Prefer the earlier segment at a crossing, never jump to the next leg.
    if (distance + 2 < best) {
      best = distance
      offset = candidate
    }
  }
  const outside = best > Math.max(45, fix.accuracy * 2)
  const awaySince = outside ? (prev.awaySince === null || dt > 15 ? fix.at : prev.awaySince) : null
  const strikes = outside ? (dt > 15 ? 1 : prev.strikes + 1) : 0
  const deviated = strikes >= 3 && awaySince !== null && fix.at - awaySince >= 8000
  const progress = outside ? prev.progress : Math.max(offset, prev.progress)
  const near =
    !outside &&
    route.total - progress < 55 &&
    metres(fix, route.line.at(-1)!) <= Math.max(35, fix.accuracy)
  const state: Tracking = {
    ...prev,
    last: fix,
    progress,
    awaySince,
    strikes,
    signal: near ? 'near_stop' : deviated ? 'off_course' : outside ? 'checking' : 'on_route',
  }
  const refresh =
    !near && !outside && progress - prev.lastRouteProgress >= 250 && now - prev.lastRouteTime >= 90000
  if (now >= prev.coolUntil && (deviated || refresh)) {
    state.coolUntil = now + 30000
    state.lastRouteProgress = progress
    state.lastRouteTime = now
    return { state, accepted: true, request: deviated ? 'reroute' : 'refresh' }
  }
  return { state, accepted: true }
}
export function estimate(q: Quote, t: Trip, progress: number, now: number) {
  const first = q.drive.legs[0]
  if (!first) return q
  const total = routeIndex(first.line).total
  const remaining = 1 - Math.min(1, progress / (total || 1))
  const drive = {
    ...q.drive,
    legs: [
      {
        ...first,
        ms: Math.round(first.ms * remaining),
        distance: Math.round(first.distance * remaining),
      },
      ...q.drive.legs.slice(1),
    ],
  }
  return { ...q, timing: calculate(t.plan, drive, now, t.visited, t.stoppedAt) }
}
export function replay(line: Point[]) {
  const start = line[0]!,
    b = line.find((p) => metres(start, p) > 35) ?? line.at(-1)!
  const dx = (b.lng - start.lng) * Math.cos((start.lat * Math.PI) / 180),
    dy = b.lat - start.lat
  const length = Math.hypot(dx, dy) || 1
  const east = length === 1 && dx === 0 ? 1 : dy / length,
    north = -dx / length
  // Deliberately simulated offsets. No stored provider track or person’s location.
  return [0, 4, 0, 75, 100, 125, 160].map((away, i) => ({
    lat: start.lat + (north * away) / 111195,
    lng: start.lng + (east * away) / (111195 * Math.cos((start.lat * Math.PI) / 180)),
    accuracy: i === 1 ? 70 : 9,
  }))
}
