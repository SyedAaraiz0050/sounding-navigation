import { z } from 'zod'
import { DateTime } from 'luxon'
export const zone = 'America/St_Johns'
export const point = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
})
export type Point = z.infer<typeof point>
export const inRegion = (p: Point) => p.lat >= 47.2 && p.lat <= 47.9 && p.lng >= -53.2 && p.lng <= -52.5
export const intermediate = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'] as const
export const maxStops = intermediate.length
export const stopLimit =
  'This demo is intentionally limited to eight stops along the way to stay within the free map allowance. Please split the trip or remove a stop.'
export const tripOnly = 'I can only help with trips and directions. Where would you like to go?'
export const scopeWarning =
  'I can only help with trips and directions. Another unrelated request will pause AI for two minutes.'
export const scopePause =
  'I’m pausing AI for two minutes because of repeated unrelated requests. You can still plan by address.'
export const returnLabel = 'Return to start'
export const slot = z.enum(['start', ...intermediate, 'end'])
export type Slot = z.infer<typeof slot>
export const category = z.enum(['address', 'venue', 'fuel', 'coffee', 'pharmacy', 'gps', 'return'])
export type Kind = z.infer<typeof category>
export const strength = z.enum(['none', 'preferred', 'required'])
export const query = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}<>]+$/u)
export const stop = z.strictObject({
  slot,
  kind: category,
  query,
  minutes: z.int().min(0).max(180),
  parking: strength,
  quiet: strength,
})
export type Stop = z.infer<typeof stop>
export const plan = z
  .strictObject({
    stops: z
      .array(stop)
      .min(2)
      .max(maxStops + 2),
    deadline: z.int().positive().nullable(),
    strict: z.boolean(),
  })
  .superRefine((p, ctx) => {
    const bad = p.stops.some((s, i) => {
      const last = i === p.stops.length - 1
      return (
        (i === 0) !== (s.slot === 'start') ||
        last !== (s.slot === 'end') ||
        (i !== 0 && s.kind === 'gps') ||
        ((i === 0 || last) && s.minutes !== 0) ||
        (i === 0 && (s.parking !== 'none' || s.quiet !== 'none')) ||
        (s.kind === 'gps' && s.query !== 'Current location') ||
        (s.kind === 'return' &&
          (!last ||
            p.stops.length < 3 ||
            s.query !== returnLabel ||
            s.parking !== 'none' ||
            s.quiet !== 'none'))
      )
    })
    if (bad || new Set(p.stops.map((s) => s.slot)).size !== p.stops.length)
      ctx.addIssue({ code: 'custom', message: 'Check endpoints and repeated stops' })
  })
export type Plan = z.infer<typeof plan>
export const placeId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_-]+$/)
export const attribution = z.strictObject({
  provider: z.string().max(120),
  uri: z.string().url().startsWith('https://').max(1024).nullable(),
})
export const place = z.strictObject({
  id: placeId,
  name: z.string().min(1).max(200),
  address: z.string().max(300),
  point,
  parking: z.boolean().nullable(),
  credits: z.array(attribution).max(10),
})
export type Place = z.infer<typeof place>
export type Candidate = Place & { seal: string }
export type Selection = Partial<Record<Slot, Candidate>>
export const proposed = z.strictObject({ plan, ids: z.partialRecord(slot, placeId) })
export type Proposed = z.infer<typeof proposed>
export type Draft = Proposed & { id: string; journey: string; version: number; base: number }
export const leg = z.strictObject({
  distance: z.number().nonnegative().max(500000),
  ms: z.int().nonnegative().max(86400000),
  line: z.array(point).min(2).max(20000),
})
export const drive = z.strictObject({
  legs: z
    .array(leg)
    .min(1)
    .max(maxStops + 1),
  source: z.enum(['Google Maps', 'Test fixture']),
  fallback: z.boolean(),
})
export type Drive = z.infer<typeof drive>
export type Issue = { slot: Slot; reason: 'parking' | 'quiet' | 'deadline' | 'source_conflict' }
export type Quote = {
  id: string
  created: number
  expires: number
  drive: Drive
  issues: Issue[]
  timing: Timing
}
export type Trip = Proposed & {
  id: string
  revision: number
  visited: number
  phase: 'active' | 'stopped' | 'ended'
  stoppedAt: number | null
  saveHistory: boolean
}
export type HistoryItem = { id: string; journey: string | null; saved: string; stops: Stop[] }
export type Evidence = {
  id: string
  summary: string
  passage: string
  url: string
  title: string
  section: string
  checked: string
}
export type Answer = {
  claims: Evidence[]
  reason: string | null
  method: 'lexical' | 'model' | 'hybrid' | 'unknown'
}
export type Capacity = {
  total: number
  daily: number
  left: number
  today: number
  retry: number
  providerWait: number
}
export const defaultDwell = (kind: Kind) =>
  kind === 'fuel' ? 5 : kind === 'coffee' || kind === 'pharmacy' ? 10 : 0
export function inputStop(slot: Slot, query: string, kind: Kind = 'venue'): Stop {
  return {
    slot,
    query,
    kind,
    minutes: slot === 'start' || slot === 'end' ? 0 : defaultDwell(kind),
    parking: 'none',
    quiet: 'none',
  }
}
export function nextSlot(stops: Stop[]) {
  return intermediate.find((s) => !stops.some((item) => item.slot === s))
}
export function asLocal(ms: number) {
  return DateTime.fromMillis(ms, { zone })
}
export function clock(ms: number, now = Date.now()) {
  const dt = asLocal(ms)
  return dt
    .toFormat(dt.hasSame(asLocal(now), 'day') ? 'h:mm a' : 'ccc d LLL, h:mm a')
    .replace('AM', 'am')
    .replace('PM', 'pm')
}
export function readableMinutes(ms: number) {
  const m = Math.ceil(Math.abs(ms) / 60000)
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : `${m} min`
}
export function timeField(ms: number) {
  return asLocal(ms).toFormat("yyyy-MM-dd'T'HH:mm")
}
export function localInstant(text: string, now: number) {
  const dt = DateTime.fromFormat(text, "yyyy-MM-dd'T'HH:mm", { zone })
  if (
    !dt.isValid ||
    timeField(dt.toMillis()) !== text ||
    dt.getPossibleOffsets().length !== 1 ||
    dt.toMillis() <= now
  )
    return null
  return dt.toMillis()
}
export function meets(deadline: number | null, strict: boolean, arrival: number) {
  return deadline === null || (strict ? arrival < deadline : arrival <= deadline)
}
export function calculate(
  p: Plan,
  drive: Drive,
  now: number,
  visited = 0,
  stoppedAt: number | null = null,
) {
  const remaining = p.stops.slice(1 + visited)
  if (remaining.length !== drive.legs.length) throw Error('Route legs do not match pending stops')
  const current =
    stoppedAt == null
      ? 0
      : Math.max(0, (p.stops[visited]?.minutes ?? 0) * 60000 - Math.max(0, now - stoppedAt))
  const atStops = remaining.reduce((v, s) => v + s.minutes * 60000, current)
  const driving = drive.legs.reduce((v, l) => v + l.ms, 0)
  const distance = drive.legs.reduce((v, l) => v + l.distance, 0)
  const arrival = now + atStops + driving
  let t = now + current
  const arrivals = remaining.map((s, i) => {
    t += drive.legs[i]!.ms
    const value = t
    t += s.minutes * 60000
    return value
  })
  return {
    arrivals,
    arrival,
    atStops,
    driving,
    distance,
    slack: p.deadline === null ? null : p.deadline - arrival,
    feasible: meets(p.deadline, p.strict, arrival),
  }
}
export type Timing = ReturnType<typeof calculate>
export function metres(a: Point, b: Point) {
  const rad = Math.PI / 180
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)))
}
export function verifiedDrive(raw: unknown, points: (Point | undefined)[]) {
  const d = drive.parse(raw)
  if (d.legs.length !== points.length - 1) throw Error('Missing leg')
  d.legs.forEach((leg, i) => {
    const from = points[i],
      to = points[i + 1],
      first = leg.line[0]!,
      last = leg.line.at(-1)!
    const len = leg.line.reduce((n, p, j) => n + (j ? metres(leg.line[j - 1]!, p) : 0), 0)
    if (
      !leg.line.every(inRegion) ||
      (from && metres(from, first) > 1500) ||
      (to && metres(to, last) > 1500) ||
      (i && metres(d.legs[i - 1]!.line.at(-1)!, first) > 500) ||
      leg.distance + 100 < len * 0.75 ||
      leg.distance > len * 2 + 500 ||
      (leg.ms === 0 && leg.distance > 10) ||
      leg.distance > leg.ms * 0.06 + 30
    )
      throw Error('Implausible leg')
  })
  return d
}
