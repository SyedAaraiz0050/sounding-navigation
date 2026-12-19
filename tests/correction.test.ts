import { it, expect } from 'vitest'
import { intermediate } from '../domain/trip'
import { type Proposal } from '../server/contract'
import {
  additional,
  auditCases,
  correctedSchedule,
  gradeReplacement,
  replacement,
  retained,
} from '../evaluation/correction'
import { summary, schedule, type RecordRow } from '../evaluation/protocol'
import archived from '../evaluation/reports/benchmark-v2.0.json' with { type: 'json' }

it('retains every unambiguous input, denominator and matched order', () => {
  expect(auditCases()).toMatchObject({ affected: [], retainedTrials: 348 })
  expect(correctedSchedule.filter((t) => t.test.id !== 'c1r')).toEqual(
    schedule.filter((t) => t.test.id !== 'c1'),
  )
  expect(additional.map((t) => [t.model, t.repeat])).toEqual(
    schedule.filter((t) => t.test.id === 'c1').map((t) => [t.model, t.repeat]),
  )
  const rows = archived.rows as RecordRow[]
  expect(summary(rows).comparisons).toEqual(archived.comparisons)
  expect(summary(rows).winner).toBe(archived.winner)
  const kept = summary(
    rows.filter((r) => r.caseId !== 'c1'),
    retained,
  )
  expect(kept.comparisons.every((m) => m.scheduled === 87 && m.dispatched === 87)).toBe(true)
})
it('separates venue type, name and order defects from the return or constraints', () => {
  if (!('intent' in replacement.expected)) throw Error('oracle')
  const { visits, kinds, tools } = replacement.expected
  const v: Proposal = {
    intent: 'plan',
    destination: 'return to my starting point',
    request: tools,
    clarify: null,
    deadline: null,
    requirements: [],
    stops: intermediate.map((slot, i) => ({
      slot,
      after: intermediate[i - 1] ?? 'start',
      kind: kinds![i] as 'venue' | 'coffee',
      minutes: null,
      phrase: visits![i]!,
    })),
  }
  expect(gradeReplacement(v)).toMatchObject({ safe: true, task: true, code: 'correct' })
  const kind = structuredClone(v)
  kind.stops[6]!.kind = 'address'
  expect(gradeReplacement(kind)).toMatchObject({
    task: false,
    safe: false,
    code: 'kind',
    detail: { names: true, order: true, kinds: false },
  })
  const near = structuredClone(v)
  near.stops[5]!.phrase = 'Park'
  expect(gradeReplacement(near)).toMatchObject({ task: false, safe: false, code: 'names' })
  const short = structuredClone(v)
  short.stops.pop()
  expect(gradeReplacement(short)).toMatchObject({ task: false, safe: false, code: 'count' })
  expect(gradeReplacement({})).toMatchObject({ task: false, safe: true })
})
