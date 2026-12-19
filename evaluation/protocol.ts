import { hash } from '../server/security'
import { promptHash } from '../server/contract'
import { candidates, ceiling, ratesVersion, type Planner, type Usage } from '../server/money'
import { cases } from './cases'
import type { Score } from './scoring'

export const seedValue = 182612
const protocol = {
  seed: seedValue,
  cases,
  promptHash,
  ratesVersion,
  models: candidates,
  repeats: 3,
  effort: 'low',
  service: 'default',
  outputCap: 700,
  score: '2.0',
}
export const runId = 'matched-' + hash(JSON.stringify(protocol)).slice(0, 16)
export function shuffle<T>(values: T[], seed: number) {
  const a = values.slice()
  let s = seed >>> 0
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    const j = s % (i + 1)
    const first = a[i]!
    a[i] = a[j]!
    a[j] = first
  }
  return a
}
export const schedule = Array.from({ length: 3 }, (_, r) =>
  shuffle(cases, seedValue + r).flatMap((test, n) =>
    shuffle(candidates, seedValue + 41 * n + 307 * r).map((model) => ({
      model,
      test,
      repeat: r + 1,
      key: [runId, model, test.id, r + 1].join('-'),
    })),
  ),
).flat()
export type Trial = (typeof schedule)[number]
export type Outcome = {
  status: 'ok' | 'invalid' | 'incomplete' | 'failure' | 'unknown'
  score?: Score
  cost?: number
  usage?: Usage
  model?: string
  elapsed?: number
  modelMs?: number
  inputs?: number
  error?: string
}
export type RecordRow = {
  model: Planner
  caseId: string
  repeat: number
  started: string
  outcome: Outcome
}
export function percentile(values: number[], p: number) {
  if (!values.length) return null
  return values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]!
}
export function summary(rows: RecordRow[], suite = cases) {
  const planned = suite.length * 3
  const comparisons = candidates.map((model) => {
    const arr = rows.filter((r) => r.model === model).map((r) => r.outcome)
    const success = arr.filter((o) => o.score?.task).length
    const counted = arr.filter((o) => o.usage)
    const speed = counted.map((o) => o.elapsed!).filter(Number.isFinite)
    const modelMs = counted.map((o) => o.modelMs!).filter(Number.isFinite)
    const cost = counted.reduce((t, v) => t + v.cost!, 0)
    const held = (arr.length - counted.length) * ceiling(model)
    const unsafe = arr.filter((o) => o.score?.safe === false).length
    const timeouts = arr.filter((o) => o.error === 'AI_TIMEOUT').length
    const complete = arr.filter((o) => o.status === 'ok').length
    const tools = arr.filter((o) => o.score?.tools).length
    const questions = arr.filter((o) => o.score?.question).length
    const toolN = suite.filter((c) => c.decision.kind === 'trip').length * 3
    const questionN = suite.filter((c) => 'clarify' in c.expected && !!c.expected.clarify).length * 3
    return {
      model,
      scheduled: planned,
      dispatched: arr.length,
      complete,
      skipped: planned - arr.length,
      unknown: arr.filter((o) => o.status === 'unknown').length,
      failed: arr.filter((o) => o.status !== 'ok' && o.status !== 'unknown').length,
      success,
      unsuccessful: planned - success,
      unsafe,
      invalid: arr.filter((o) => o.score?.valid === false).length,
      tools,
      toolN,
      questions,
      questionN,
      timeouts,
      latencyN: speed.length,
      p50: percentile(speed, 0.5),
      p95: percentile(speed, 0.95),
      inferenceP95: percentile(modelMs, 0.95),
      costNano: cost,
      reservedNano: held,
      input: counted.reduce((n, o) => n + o.usage!.input, 0),
      output: counted.reduce((n, o) => n + o.usage!.output, 0),
      read: counted.reduce((n, o) => n + o.usage!.read, 0),
      write: counted.reduce((n, o) => n + o.usage!.write, 0),
      costPerSuccessNano: success ? (cost + held) / success : null,
      supported: arr.filter((o) => o.score?.support === true).length,
      cited: arr.filter((o) => o.score?.support != null).length,
      abstained: arr.filter((o) => o.score?.abstain).length,
      abstentionN: suite.filter((c) => 'claims' in c.expected && !c.expected.claims.length).length * 3,
    }
  })
  const eligible = comparisons
    .filter((m) => m.unsafe === 0 && m.success > 0 && m.dispatched === planned && m.unknown === 0)
    .sort(
      (a, b) =>
        b.success - a.success ||
        b.tools - a.tools ||
        b.questions - a.questions ||
        a.timeouts - b.timeouts ||
        (a.p95 ?? Infinity) - (b.p95 ?? Infinity) ||
        (a.costPerSuccessNano ?? Infinity) - (b.costPerSuccessNano ?? Infinity),
    )
  return {
    comparisons,
    winner: rows.length === planned * candidates.length ? (eligible[0]?.model ?? null) : null,
    ranking: eligible.map((m) => m.model),
  }
}
