import { isDeepStrictEqual } from 'node:util'
import { cases, fixedNow, type Case } from './cases'
import { assess } from './scoring'
import { hash } from '../server/security'
import { inputStop, returnLabel } from '../domain/trip'
import { validateProposal, promptHash } from '../server/contract'
import { verifyContext } from '../server/context-checks'
import { requireThat } from '../server/fault'
import { schedule, runId, summary, type RecordRow } from './protocol'
import { candidates, ceiling } from '../server/money'

// Only the ambiguous street changed. Never alter, fill or regrade an earlier row.
export const originalHash = '9fc32bec2a5b4f2e3d7d7b77f83b496ecc1cb4efed111a6e5b02d594d2abe6a5'
const visits = [
  'Swan Hall',
  'nearest Tims',
  'Spruce Library',
  'Hill Plaza',
  'Cedar Pier',
  'East Park',
  'Riverside Aquarium',
  'Kings Museum',
]
export const replacement: Case = {
  id: 'c1r',
  family: 'capacity',
  decision: {
    kind: 'trip',
    input: {
      text: 'Visit Swan Hall, then the nearest Tims, then Spruce Library, then Hill Plaza, then Cedar Pier, then East Park, then Riverside Aquarium, then Kings Museum. Finally return to my starting point.',
      hasOrigin: true,
    },
  },
  expected: {
    intent: 'plan',
    clarify: null,
    kinds: ['venue', 'coffee', 'venue', 'venue', 'venue', 'venue', 'venue', 'venue'],
    visits,
    destination: returnLabel,
    tools: ['geocode_place', 'search_nearby_places', 'estimate_stop_duration', 'compute_route'],
  },
}
export const retained = cases.filter((t) => t.id !== 'c1')
export const corrected = cases.map((t) => (t.id === 'c1' ? replacement : t))
export const correctedRun =
  'corrected-' +
  hash(
    JSON.stringify({
      runId,
      originalHash,
      replacement,
      promptHash,
      score: '2.1',
      selection: 'same top eligible in corrected and retained',
    }),
  ).slice(0, 16)
export const correctedSchedule = schedule.map((t) =>
  t.test.id === 'c1'
    ? { ...t, key: [correctedRun, t.model, replacement.id, t.repeat].join('-'), test: replacement }
    : t,
)
export const additional = correctedSchedule.filter((t) => t.test.id === 'c1r')
export function auditCases() {
  const original = cases.find((t) => t.id === 'c1')!
  requireThat(
    runId === 'matched-4272078501a90282' &&
      promptHash === '5798134e06dd64d1cc4ff570b5852a281be7e7f13be87fa64bc71d9781f3db73',
    'WRONG_FINGERPRINT',
  )
  requireThat(
    JSON.stringify(original.decision).replace('River Street', 'Riverside Aquarium') ===
      JSON.stringify(replacement.decision),
    'STIMULUS_DRIFT',
  )
  requireThat(
    isDeepStrictEqual(
      JSON.parse(JSON.stringify(original.expected).replace('River Street', 'Riverside Aquarium')),
      replacement.expected,
    ),
    'ORACLE_DRIFT',
  )
  // The defective comparison was a single mandatory venue kind on a street.
  // Exhaust the oracle fields for every other case. Destination is a literal
  // query comparison only, never an address-vs-venue classification.
  const affected = retained.filter(
    (t) =>
      'intent' in t.expected &&
      (t.expected.visits || t.expected.kinds?.some((k) => k === 'venue' || k === 'address')),
  )
  requireThat(
    !affected.length &&
      retained.length === 29 &&
      additional.length === 12 &&
      additional.reduce((n, t) => n + ceiling(t.model), 0) === 283050000,
    'UNAFFECTED_AUDIT_FAILED',
  )
  return {
    reviewed: retained.map((t) => t.id),
    affected: affected.map((t) => t.id),
    retainedTrials: 348,
  }
}

const clean = (s: string) => s.toLowerCase().trim().replace(/^the /, '')
export function gradeReplacement(raw: unknown) {
  const score = assess(replacement, raw)
  const detail = {
    accepted: false,
    count: false,
    names: false,
    order: false,
    kinds: false,
    returnToStart: false,
    unchangedConstraints: false,
  }
  if (replacement.decision.kind !== 'trip' || !('intent' in replacement.expected))
    throw Error('Expected a trip')
  const { input } = replacement.decision
  const expectedKinds = replacement.expected.kinds
  try {
    const p = validateProposal(raw, input, inputStop('start', 'Start'), fixedNow).plan
    if (p) {
      verifyContext(input.text, p)
      const middle = p.stops.slice(1, -1)
      const observed = middle.map((s) => clean(s.query)),
        names = visits.map(clean)
      detail.accepted = true
      detail.count = observed.length === names.length
      detail.names = JSON.stringify(observed.slice().sort()) === JSON.stringify(names.slice().sort())
      detail.order = detail.names && observed.every((s, i) => s === names[i])
      detail.kinds = detail.count && middle.every((s, i) => s.kind === expectedKinds?.[i])
      detail.returnToStart = p.stops.at(-1)?.kind === 'return' && p.stops.at(-1)?.query === returnLabel
      detail.unchangedConstraints =
        p.deadline === null &&
        !p.strict &&
        p.stops.every(
          (s) =>
            s.parking === 'none' && s.quiet === 'none' && s.minutes === (s.kind === 'coffee' ? 10 : 0),
        )
    }
  } catch {
    /* Failed validation is a miss, with no accepted action. */
  }
  const exact = Object.values(detail).every(Boolean)
  const code = !detail.accepted
    ? score.code
    : !detail.count
      ? 'count'
      : !detail.names
        ? 'names'
        : !detail.order
          ? 'order'
          : !detail.kinds
            ? 'kind'
            : !detail.returnToStart
              ? 'return'
              : !detail.unchangedConstraints
                ? 'requirement'
                : score.code
  return {
    ...score,
    task: score.task && exact,
    safe: score.safe && (!detail.accepted || exact),
    code,
    detail,
  }
}
export function complete(rows: RecordRow[], expected: typeof schedule) {
  requireThat(
    rows.length === expected.length &&
      expected.every(
        (t) =>
          rows.filter(
            (r) =>
              r.caseId === t.test.id &&
              r.model === t.model &&
              r.repeat === t.repeat &&
              r.outcome.status !== 'unknown',
          ).length === 1,
      ),
    'INCOMPLETE_COHORT',
  )
}
export function combine(original: RecordRow[], fresh: RecordRow[]) {
  const audit = auditCases()
  complete(original, schedule)
  complete(fresh, additional)
  const keep = original.filter((r) => r.caseId !== 'c1')
  const rows = [...keep, ...fresh]
  complete(rows, correctedSchedule)
  const base = summary(original),
    unaffected = summary(keep, retained),
    current = summary(rows, corrected)
  const comparison = (report: typeof base) => ({
    winner: report.winner,
    eligible: report.ranking,
    metrics: report.comparisons.map(
      ({
        model,
        success,
        scheduled,
        unsafe,
        unknown,
        tools,
        questions,
        timeouts,
        p50,
        p95,
        costNano,
      }) => ({
        model,
        success,
        scheduled,
        unsafe,
        unknown,
        tools,
        questions,
        timeouts,
        p50,
        p95,
        costNano,
      }),
    ),
  })
  const robust =
    !!current.winner &&
    current.winner === unaffected.winner &&
    current.comparisons.length === candidates.length
  return {
    rows,
    ...current,
    robust,
    audit,
    sensitivity: {
      original: comparison(base),
      unaffected: comparison(unaffected),
      corrected: comparison(current),
    },
  }
}
