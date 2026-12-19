import type { Express } from 'express'
import { z } from 'zod'
import decisions from '../evaluation/reports/benchmark.json' with { type: 'json' }
import offline from '../evaluation/reports/regression.json' with { type: 'json' }
import { candidates } from './money'
import { summary, type RecordRow } from '../evaluation/protocol'
import {
  correctedRun as runId,
  correctedSchedule as schedule,
  corrected,
  retained,
} from '../evaluation/correction'
import { promptHash } from './contract'
import { Fault } from './fault'

// These files are part of the reviewed build. This endpoint has no reference to
// the live event store, session data, credentials, or a provider client.
const digest = z.string().regex(/^[0-9a-f]{40}$/)
const latency = z.number().nonnegative()
const suite = z.object({
  run: z.string().regex(/^offline-\d+$/),
  timestamp: z.iso.datetime(),
  commit: digest,
  rows: z.array(
    z.object({
      id: z.string().regex(/^R\d+$/),
      area: z.string().max(64),
      input: z.string().max(180),
      expected: z.string().max(180),
      actual: z.string().max(180),
      passed: z.boolean(),
      ms: latency,
      evidence: z.string().regex(/^(tests|server)\/[a-zA-Z0-9./-]+\.ts$/),
    }),
  ),
  steps: z.array(
    z.object({
      action: z.string().max(64),
      ms: latency,
      outcome: z.enum(['approved', 'empty', 'candidates']),
    }),
  ),
})
function readRelease() {
  if (
    decisions.runId !== runId ||
    decisions.promptHash !== promptHash ||
    decisions.rows.length !== schedule.length
  )
    return
  const rows = decisions.rows as RecordRow[]
  if (
    !schedule.every((t) =>
      rows.some((r) => r.caseId === t.test.id && r.repeat === t.repeat && r.model === t.model),
    )
  )
    return
  const measured = summary(rows, corrected)
  if (
    !decisions.robust ||
    summary(
      rows.filter((r) => r.caseId !== 'c1r'),
      retained,
    ).winner !== measured.winner
  )
    return
  if (
    !measured.winner ||
    measured.winner !== decisions.winner ||
    JSON.stringify(measured.comparisons) !== JSON.stringify(decisions.comparisons)
  )
    return
  const trials = candidates.map((model) => ({
    model,
    misses: rows
      .filter((r) => r.model === model && !r.outcome.score?.task)
      .map((r) => ({
        caseId: r.caseId,
        repeat: r.repeat,
        reason: z
          .enum([
            'requirement',
            'tools',
            'intent',
            'rejected',
            'schema',
            'deadline',
            'order',
            'evidence',
          ])
          .catch('rejected')
          .parse(r.outcome.score?.code),
      })),
  }))
  return {
    runId,
    commit: digest.parse(decisions.commit),
    timestamp: z.iso.datetime().parse(rows[0]!.started),
    ...measured,
    trials,
    offline: suite.parse(offline),
  }
}
export type ReleaseReport = NonNullable<ReturnType<typeof readRelease>>
let published: ReleaseReport | undefined
try {
  published = readRelease()
} catch {
  /* The trip service remains available if a build report is missing. */
}
export function evaluation(app: Express) {
  app.get(['/api/v1/evaluation', '/api/v1/evaluation/report'], (req, res) => {
    if (!published) throw new Fault('NO_REPORT', 404)
    if (req.path.endsWith('/report')) res.attachment('sounding-evaluation.json')
    res.json(published)
  })
}
