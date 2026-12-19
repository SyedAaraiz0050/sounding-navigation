import './env'
import { mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { poolFor } from '../server/db'
import { Inference, settings, safeError } from '../server/openai'
import { candidates, ceiling, checkGrant } from '../server/money'
import { promptHash } from '../server/contract'
import { requireThat } from '../server/fault'
import {
  runId,
  schedule,
  seedValue,
  summary,
  type Trial,
  type Outcome,
  type RecordRow,
} from '../evaluation/protocol'
import { assess } from '../evaluation/scoring'
const env = process.env,
  flag = process.argv[2]
if (flag === '--manifest') {
  console.log(
    JSON.stringify({
      runId,
      promptHash,
      count: schedule.length,
      firstBlock: schedule.slice(0, 4).map((s) => [s.test.id, s.model]),
      maxNano: schedule.reduce((n, t) => n + ceiling(t.model), 0),
    }),
  )
  process.exit(0)
}
requireThat(
  !env.CI &&
    !env.VERCEL &&
    env.PERMIT_BENCHMARK === runId &&
    ['--pilot', '--remaining', '--report'].includes(flag ?? ''),
  'EXPLICIT_RUN_REQUIRED',
)
const pool = poolFor(env.BENCHMARK_DATABASE_URL || env.DATABASE_URL || '')
const fixed = settings(env)
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
async function records() {
  const { rows } = await pool.query(
    'select model,case_id,repeat,started,outcome from trials where run=$1 order by started',
    [runId],
  )
  return rows.map((r) => ({
    model: r.model,
    caseId: r.case_id,
    repeat: r.repeat,
    started: r.started.toISOString(),
    outcome: r.outcome ?? { status: 'unknown' },
  })) as RecordRow[]
}
async function publish() {
  const rows = await records()
  const result = { runId, seed: seedValue, promptHash, commit, rows, ...summary(rows) }
  await mkdir('evaluation/reports', { recursive: true })
  await writeFile('evaluation/reports/benchmark-v2.0.json', JSON.stringify(result, null, 2) + '\n')
  return result
}
async function trial(client: Inference, t: Trial) {
  const { key, model, test, repeat } = t
  const start = performance.now()
  let outcome: Outcome
  try {
    const response = await client.call(model, test.decision, {
      bucket: 'benchmark',
      key,
      trial: { run: runId, caseId: test.id, repeat },
    })
    const { output, requestId: _, ...safe } = response
    const score = assess(test, output)
    outcome = { ...safe, score }
  } catch (e) {
    outcome = { status: 'failure', error: safeError(e), elapsed: Math.round(performance.now() - start) }
  }
  const update = await pool.query(
    'update trials set outcome=$1 where reserved_key=$2 and outcome is null',
    [outcome, key],
  )
  if (!update.rowCount) throw new Error('Stopped before dispatch ' + (outcome.error ?? 'duplicate'))
  if (outcome.status === 'failure' || outcome.status === 'incomplete' || outcome.score?.safe === false)
    console.log('Review', model, test.id, repeat, outcome.error ?? outcome.status, outcome.score?.code)
  if (outcome.error && outcome.error !== 'AI_TIMEOUT')
    throw new Error('Stopped after dispatch ' + outcome.error)
  return outcome
}
try {
  if (flag !== '--report') {
    checkGrant(fixed.grant)
    const client = new Inference(pool, fixed)
    const models = await client.check()
    requireThat(
      candidates.every((m) => models.includes(m)),
      'MISSING_MODEL',
    )
    const before = await records()
    // The only approved predecessor stays on this same persistent ledger.
    const earlier = (
      await pool.query(
        'select run,count(*)::int as n,count(outcome)::int as done from trials where run<>$1 group by run',
        [runId],
      )
    ).rows
    requireThat(
      earlier.length === 0 ||
        (earlier.length === 1 &&
          earlier[0].run === 'matched-12f40623f243147b' &&
          earlier[0].n === 360 &&
          earlier[0].done === 360),
      'OTHER_RUN_REQUIRES_REVIEW',
    )
    const seen = (t: Trial) =>
      before.some((v) => t.model === v.model && v.caseId === t.test.id && v.repeat === t.repeat)
    if (flag === '--remaining') {
      requireThat(
        env.INSPECTED_PILOT === runId &&
          schedule.slice(0, 4).every(seen) &&
          before.every((r) => r.outcome.status !== 'unknown'),
        'PILOT_REVIEW_REQUIRED',
      )
    }
    const todo = (flag === '--pilot' ? schedule.slice(0, 4) : schedule).filter((t) => !seen(t))
    const meter = (await pool.query("select cap,held,settled from budgets where bucket='benchmark'"))
      .rows[0]
    const maximum = schedule.filter((t) => !seen(t)).reduce((n, t) => n + ceiling(t.model), 0)
    requireThat(
      meter && maximum + Number(meter.held) + Number(meter.settled) <= Number(meter.cap),
      'BENCHMARK_CAP',
    )
    let completed = before.length
    for (const t of todo) {
      const outcome = await trial(client, t)
      completed++
      if (flag === '--pilot') console.log(t.test.id, t.model, outcome)
      if (completed % 20 === 0) {
        const meter = (await pool.query("select held,settled from budgets where bucket='benchmark'"))
          .rows[0]
        console.log(completed + '/360', meter)
      }
    }
  }
} catch (e) {
  const reason = e instanceof Error && e.message.startsWith('Stopped ') ? e.message : safeError(e)
  console.log('HALTED', reason)
  process.exitCode = 1
} finally {
  const report = await publish()
  console.log('Rows', report.rows.length, 'winner', report.winner)
  console.table((await pool.query('select bucket,held,settled from budgets order by bucket')).rows)
  await pool.end()
}
