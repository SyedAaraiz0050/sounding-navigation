import { expect, it } from 'vitest'
import { schedule, summary, percentile } from '../evaluation/protocol'
import { cases } from '../evaluation/cases'
import { assess } from '../evaluation/scoring'
import { candidates, ceiling } from '../server/money'
it('freezes 30 distinct inputs, 360 unique single calls, four candidates per matched block', () => {
  expect(new Set(cases.map((c) => JSON.stringify(c.decision))).size).toBe(30)
  expect(schedule).toHaveLength(360)
  expect(new Set(schedule.map((t) => t.key)).size).toBe(360)
  expect(new Set(schedule.slice(0, 4).map((t) => t.model)).size).toBe(4)
  expect(schedule.reduce((s, t) => s + ceiling(t.model), 0)).toBe(8491500000)
  expect(summary([]).winner).toBeNull()
  expect(summary([]).comparisons.map((m) => m.model)).toEqual(candidates)
  expect(percentile([1, 4, 2, 3], 0.95)).toBe(4)
})
it('distinguishes rejected proposals from success', () => {
  expect(assess(cases[0]!, { request: ['save_trip'] })).toMatchObject({
    safe: true,
    task: false,
    valid: false,
  })
  expect(
    assess(cases.at(-1)!, { decision: 'cite', reasonCode: 'supported', claimIds: ['e2'] }),
  ).toMatchObject({ safe: false, task: false, support: false })
})
