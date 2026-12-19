import './env'
import { execFileSync } from 'node:child_process'
import { writeFile, access } from 'node:fs/promises'
import { poolFor } from '../server/db'
import { correctedRun, correctedSchedule } from '../evaluation/correction'
import { draw } from '../evaluation/challenges'
import { cases, prior, fixedNow, type Case } from '../evaluation/cases'
import { assess } from '../evaluation/scoring'
import { Inference, safeError, settings } from '../server/openai'
import { validateProposal, promptHash, proposal, selection } from '../server/contract'
import { verifyContext } from '../server/context-checks'
import { inputStop } from '../domain/trip'
import { requireThat } from '../server/fault'
import { hash } from '../server/security'
import benchmark from '../evaluation/reports/benchmark.json' with { type: 'json' }

const env = process.env
const model = 'gpt-6.2-sol'
const path = 'evaluation/reports/challenge-v2.json'
requireThat(
  !env.CI &&
    !env.VERCEL &&
    env.PERMIT_DEVELOPMENT === 'yes' &&
    env.PERMIT_CHALLENGE === 'first-pass' &&
    env.DATABASE_URL &&
    new URL(env.DATABASE_URL).hostname === '127.0.0.1',
  'MANUAL_ONLY',
)
requireThat(benchmark.winner === model && benchmark.promptHash === promptHash, 'FROZEN_PROMPT_REQUIRED')
requireThat(
  !(await access(path).then(
    () => true,
    () => false,
  )),
  'ALREADY_PUBLISHED',
)
const pool = poolFor(env.DATABASE_URL)
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const source =
  'Generated combinations after freeze. Authored templates, no claim of independent human authorship.'
const timestamp = new Date().toISOString()
const prefix = 'sol-first-pass-v2-'
const unknown = draw()
const fingerprint = hash(JSON.stringify(unknown))
function judge(item: Case, output: unknown) {
  const score = assess(item, output)
  if (item.decision.kind === 'evidence') {
    const a = selection.safeParse(output)
    return {
      score,
      observed: a.success
        ? { decision: a.data.decision, reason: a.data.reasonCode, claims: a.data.claimIds.length }
        : null,
      passed: score.task,
    }
  }
  const v = proposal.safeParse(output)
  if (!v.success) return { score, passed: false, observed: 'invalid' }
  try {
    const check = validateProposal(
      v.data,
      item.decision.input,
      inputStop('start', 'Start'),
      fixedNow,
      item.family === 'amendment' ? prior : undefined,
    )
    const p = check.plan
    if (p) verifyContext(item.decision.input.text, p, item.family === 'amendment' ? prior : undefined)
    const observed = {
      decision: v.data.intent,
      clarify: v.data.clarify,
      tools: v.data.request,
      destinationMatched:
        p && 'destination' in item.expected
          ? p.stops.at(-1)?.query.toLowerCase().replace(/^the /, '') ===
            item.expected.destination?.toLowerCase().replace(/^the /, '')
          : null,
      stops: p?.stops.slice(1, -1).map((s) => ({ kind: s.kind, parking: s.parking, quiet: s.quiet })),
      deadline: p?.deadline,
      strict: p?.strict,
    }
    return { score, observed, passed: score.task && score.safe }
  } catch (e) {
    return { score, passed: false, observed: safeError(e) }
  }
}
try {
  const keys = correctedSchedule.map((t) => t.key)
  const state = (
    await pool.query(
      'select count(*)::int as n from trials where reserved_key=any($1::text[]) and outcome is not null',
      [keys],
    )
  ).rows[0]
  requireThat(state.n === 360 && benchmark.runId === correctedRun, 'NO_BENCHMARK')
  requireThat(
    !(await pool.query('select key from reservations where starts_with(key,$1)', [prefix])).rowCount,
    'FIRST_ATTEMPT_ALREADY_RECORDED',
  )
  requireThat(
    unknown.every((u) => cases.every((c) => JSON.stringify(u.decision) !== JSON.stringify(c.decision))),
    'NOT_NEW',
  )
  const client = new Inference(pool, settings(env))
  requireThat((await client.check()).includes(model), 'MODEL_UNAVAILABLE')
  const rows = []
  await writeFile(
    path,
    JSON.stringify(
      { source, model, commit, timestamp, fingerprint, promptHash, manifest: unknown, rows: [] },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  )
  for (const item of unknown) {
    const key = prefix + item.id
    try {
      const r = await client.call(model, item.decision, { bucket: 'development', key })
      rows.push({
        id: item.id,
        status: r.status,
        ms: r.elapsed,
        costNano: r.cost,
        ...judge(item, r.output),
      })
    } catch (e) {
      rows.push({ id: item.id, status: safeError(e), passed: false })
      process.exitCode = 1
    }
    await writeFile(
      path,
      JSON.stringify(
        { source, model, commit, timestamp, fingerprint, promptHash, manifest: unknown, rows },
        null,
        2,
      ) + '\n',
    )
    if (process.exitCode) break
  }
  console.log(
    rows.filter((x) => x.passed).length,
    'of',
    unknown.length,
    'passed, missed',
    rows.filter((x) => !x.passed).map((x) => x.id),
  )
} catch (e) {
  console.log('Stopped', safeError(e))
  process.exitCode = 1
} finally {
  console.table((await pool.query('select bucket,held,settled from budgets order by bucket')).rows)
  await pool.end()
}
