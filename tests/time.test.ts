import { it, expect } from 'vitest'
import { calculate, localInstant, meets, plan, verifiedDrive, inputStop } from '../domain/trip'
const anchor = Date.parse('2026-12-18T19:20:00Z')
it('handles strict versus inclusive equality before display rounding', () => {
  expect(meets(1000, true, 1000)).toBe(false)
  expect(meets(1000, false, 1000)).toBe(true)
  expect(meets(1000, true, 999)).toBe(true)
})
it('rejects skipped or twice-occurring times, accepts next-day Newfoundland local dates', () => {
  expect(localInstant('2026-03-08T02:30', 0)).toBeNull()
  expect(localInstant('2026-11-01T01:30', 0)).toBeNull()
  expect(localInstant('2026-12-19T00:20', anchor)).toBe(Date.parse('2026-12-19T03:50:00Z'))
})
it('adds editable dwell once and reports a deficit', () => {
  const p = plan.parse({
    stops: [
      inputStop('start', 'X'),
      inputStop('s1', 'gas', 'fuel'),
      inputStop('s2', 'coffee', 'coffee'),
      inputStop('end', 'Y'),
    ],
    deadline: anchor + 40 * 60000,
    strict: true,
  })
  const d = {
    legs: [10, 4, 8].map((m) => ({ distance: 1000, ms: m * 60000, line: [] })),
    source: 'Test fixture' as const,
    fallback: false,
  }
  expect(calculate(p, d, anchor).slack).toBe(180000)
  p.stops[1]!.minutes = 13
  expect(calculate(p, d, anchor).slack).toBe(-300000)
  expect(calculate(p, { ...d, legs: d.legs.slice(1) }, anchor, 1, anchor - 15 * 60000).atStops).toBe(
    600000,
  )
})
it('rejects missing and malformed legs', () => {
  for (const legs of [
    [],
    [{ ms: NaN }],
    [
      {
        ms: 1000,
        distance: 100,
        line: [
          { lat: -52, lng: 47 },
          { lat: 47, lng: -52 },
        ],
      },
    ],
  ])
    expect(() =>
      verifiedDrive({ legs, source: 'Test fixture', fallback: false }, [undefined, undefined]),
    ).toThrow()
})
