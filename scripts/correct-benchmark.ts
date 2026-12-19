import './env'
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { poolFor } from '../server/db'
import { Inference, settings, safeError } from '../server/openai'
import { promptHash } from '../server/contract'
import { requireThat } from '../server/fault'
import { hash } from '../server/security'
import { ceiling, candidates } from '../server/money'
import { runId, seedValue, type Outcome, type RecordRow } from '../evaluation/protocol'
import {
  additional,
  auditCases,
  correctedRun,
  originalHash,
  combine,
  gradeReplacement,
} from '../evaluation/correction'

const path = 'evaluation/reports/benchmark-v2.0.json'
const raw = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')
const original = JSON.parse(raw) as {
  runId: string
  promptHash: string
  rows: RecordRow[]
  commit: string
}
requireThat(
  hash(raw) === originalHash && original.runId === runId && original.promptHash === promptHash,
  'ARCHIVE_MISMATCH',
)
const audit = auditCases()
const maxNano = additional.reduce((n, t) => n + ceiling(t.model), 0)
const mode = process.argv[2]
if (mode === '--manifest') {
  console.log(
    JSON.stringify({ correctedRun, runId, promptHash, audit, additional: additional.length, maxNano }),
  )
  process.exit(0)
}
const env = process.env
const url = env.BENCHMARK_DATABASE_URL || env.DATABASE_URL || ''
requireThat(
  !env.CI &&
    !env.VERCEL &&
    env.PERMIT_CORRECTION === correctedRun &&
    ['--pilot', '--remaining', '--report'].includes(mode ?? '') &&
    new URL(url).hostname === '127.0.0.1',
  'MANUAL_ONLY',
)
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
requireThat(commit === env.CORRECTION_COMMIT, 'FREEZE_REQUIRED')
const pool = poolFor(url)
async function records() {
  const { rows } = await pool.query(
    'select model,case_id,repeat,started,outcome from trials where run=$1 order by started',
    [correctedRun],
  )
  return rows.map((r) => ({
    model: r.model,
    caseId: r.case_id,
    repeat: r.repeat,
    started: r.started.toISOString(),
    outcome: r.outcome ?? { status: 'unknown' },
  })) as RecordRow[]
}
try {
  const previous = (
    await pool.query(
      'select run,count(*)::int as n,count(outcome)::int as done from trials where run<>$1 group by run',
      [correctedRun],
    )
  ).rows
  requireThat(
    previous.length === 2 &&
      [runId, 'matched-12f40623f243147b'].every((id) =>
        previous.some((r) => r.run === id && r.n === 360 && r.done === 360),
      ),
    'PERSISTENT_LEDGER_REQUIRED',
  )
  const before = await records()
  const seen = (t: (typeof additional)[number]) =>
    before.some((v) => v.repeat === t.repeat && v.model === t.model && v.caseId === t.test.id)
  requireThat(
    before.every((r) => r.outcome.status !== 'unknown'),
    'DISPATCH_UNKNOWN',
  )
  if (mode !== '--report') {
    if (mode === '--remaining')
      requireThat(
        env.INSPECTED_CORRECTION === correctedRun && additional.slice(0, 4).every(seen),
        'INSPECT_PILOT',
      )
    const meter = (await pool.query("select cap,held,settled from budgets where bucket='benchmark'"))
      .rows[0]
    requireThat(
      meter && Number(meter.settled) + Number(meter.held) + maxNano <= Number(meter.cap),
      'BENCHMARK_CAP',
    )
    const client = new Inference(pool, settings(env)),
      access = await client.check()
    requireThat(
      candidates.every((m) => access.includes(m)),
      'MODEL_ACCESS',
    )
    for (const t of (mode === '--pilot' ? additional.slice(0, 4) : additional).filter((t) => !seen(t))) {
      const { test, model, key, repeat } = t
      const start = performance.now()
      let outcome: Outcome
      try {
        const response = await client.call(model, test.decision, {
          bucket: 'benchmark',
          key,
          trial: { run: correctedRun, caseId: test.id, repeat },
        })
        const { output, requestId: _, ...result } = response
        outcome = { ...result, score: gradeReplacement(output) }
      } catch (e) {
        outcome = {
          status: 'failure',
          error: safeError(e),
          elapsed: Math.round(performance.now() - start),
        }
      }
      const stored = await pool.query(
        'update trials set outcome=$1 where reserved_key=$2 and outcome is null',
        [outcome, key],
      )
      requireThat(stored.rowCount, 'PRE_DISPATCH_STOP')
      console.log(model, repeat, outcome.status, outcome.score?.code, outcome.elapsed, outcome.cost)
      if (mode === '--pilot') console.log(outcome.score)
      if (outcome.error && outcome.error !== 'AI_TIMEOUT') throw Error('Dispatch halted')
    }
  }
  const rows = await records()
  if (rows.length === additional.length) {
    const result = {
      runId: correctedRun,
      seed: seedValue,
      promptHash,
      commit,
      parent: { runId, commit: original.commit, sha256: originalHash },
      ...combine(original.rows, rows),
    }
    await writeFile('evaluation/reports/benchmark.json', JSON.stringify(result, null, 2) + '\n')
    await writeFile(
      'evaluation/reports/sensitivity.json',
      JSON.stringify(
        { runId: correctedRun, robust: result.robust, audit: result.audit, ...result.sensitivity },
        null,
        2,
      ) + '\n',
    )
    console.log(
      'Robust',
      result.robust,
      'winner',
      result.winner,
      'cost of 12 rows',
      rows.reduce((sum, r) => sum + (r.outcome.cost ?? 0), 0),
    )
    console.table(result.sensitivity.corrected.metrics)
  } else console.log('Completed', rows.length, 'of 12')
} catch (e) {
  console.log('Halted', safeError(e))
  process.exitCode = 1
} finally {
  await pool.end()
}
