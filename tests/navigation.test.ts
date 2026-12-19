import { expect, it } from 'vitest'
import { initialTracking, project, replay, routeIndex, track } from '../domain/navigation'
const t = 1000000
const a = { lat: 47.55, lng: -52.72 },
  b = { lat: 47.555, lng: -52.72 }
const r = routeIndex([a, b])
const at = (lat: number, seconds: number, accuracy = 10, lng = a.lng) => ({
  lat,
  lng,
  at: t + seconds * 1000,
  accuracy,
})
it('projects onto segments instead of vertices and rejects stale, inaccurate and teleporting fixes', () => {
  expect(project({ ...a, lat: a.lat + 0.002 }, a, b).distance).toBeCloseTo(0)
  const s = track(initialTracking(t), at(a.lat, 0), r, t).state
  expect(track(s, at(a.lat, 1, 95), r, t + 1000).state.signal).toBe('weak')
  expect(track(s, at(b.lat, 1), r, t + 1000).state.signal).toBe('jump')
  expect(track(s, at(a.lat, 2), r, t + 20000).accepted).toBe(false)
  expect(track(s, at(a.lat, -1), r, t).accepted).toBe(false)
})
it('replay has one reroute after at least 3 good samples spanning 8 s', () => {
  const events: string[] = []
  let s = initialTracking(t)
  replay(r.line).forEach((sample, i) => {
    const now = t + i * 4100
    const e = track(s, { ...sample, at: now }, r, now)
    if (e.request) events.push(e.request)
    if (i <= 4) expect(e.request).toBeUndefined()
    s = e.state
  })
  expect(events).toEqual(['reroute'])
  expect(s.signal).toBe('off_course')
})
it('an isolated excursion resets before an ETA refresh', () => {
  let s = initialTracking(t)
  for (const fix of [at(a.lat, 0), at(a.lat, 5, 10, -52.7189), at(a.lat + 0.0001, 10)]) {
    const e = track(s, fix, r, fix.at)
    s = e.state
    expect(e.request).toBeUndefined()
  }
  expect(s.strikes).toBe(0)
  const e = track(s, at(a.lat + 0.003, 95), r, t + 95000)
  expect(e.request).toBe('refresh')
  expect(track(e.state, at(b.lat, 108), r, t + 108000).state.signal).toBe('near_stop')
})
it('prefers early segments at a self crossing', () => {
  const route = routeIndex([a, b, { ...b, lng: b.lng + 0.003 }, a, b])
  const first = at(a.lat + 0.0005, 0)
  expect(track(initialTracking(t), first, route, t).state.progress).toBeLessThan(100)
})
