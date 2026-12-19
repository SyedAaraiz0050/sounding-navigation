import { useEffect, useState } from 'react'
import { ArrowDownToLine, ArrowRight, Check, ChevronRight, ShieldCheck } from 'lucide-react'
import type { ReleaseReport } from '../server/evaluation'
import { api, explain, Problem } from './api'
import { Panel } from './chrome'
import './evidence.css'

const title = (s: string) =>
  s.slice(0, s.lastIndexOf('-')).toUpperCase() +
  ' ' +
  s.slice(s.lastIndexOf('-') + 1, s.lastIndexOf('-') + 2).toUpperCase() +
  s.slice(s.lastIndexOf('-') + 2)
const second = (n: number | null) => (n === null ? '—' : (n / 1000).toFixed(3) + ' s')
const usd = (n: number, d = 4) => '$' + (n / 1e9).toFixed(d)
const shortDate = (date: string) =>
  new Date(date).toLocaleDateString('en-CA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'America/St_Johns',
  })
type Entry = ReleaseReport['comparisons'][number]

function ModelRows({ report }: { report: ReleaseReport }) {
  const [open, set] = useState(report.winner)
  const model = report.comparisons.find((m) => m.model === open)!
  const failures = report.trials.find((x) => x.model === open)!.misses
  return (
    <>
      <div className="evidence-title">
        <div>
          <div className="eyebrow">Selected planner</div>
          <h3>{title(report.winner!)}</h3>
        </div>
        <div>
          <strong>{report.comparisons.reduce((n, m) => n + m.complete, 0)} replies</strong>
          <small>30 cases × 3 runs × 4 models</small>
        </div>
      </div>
      <p>
        Sol and Terra both passed 90 decisions. Sol’s p95 was 86 ms lower. Terra cost about one fifth as
        much. The selection rule prioritizes latency after correctness and timeouts.
      </p>
      <div className="compare" role="group" aria-label="Inspect a model">
        <div className="benchmark-row headings">
          <span>Planner</span>
          <span>Correct</span>
          <span>p95</span>
          <span>Cost (USD)</span>
        </div>
        {report.comparisons.map((m) => (
          <button
            key={m.model}
            className="benchmark-row"
            aria-pressed={m.model === open}
            onClick={() => set(m.model)}
          >
            <span>
              {title(m.model)}
              {m.model === report.winner && <Check aria-label="Selected planner" size={15} />}
            </span>
            <span>
              {m.success}/{m.scheduled}
            </span>
            <span>{second(m.p95)}</span>
            <span>{usd(m.costNano)}</span>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
      <section className="model-readout" aria-label="Model detail" aria-live="polite">
        <div className="row spaced">
          <h4>{title(model.model)}</h4>
          <small>{model.latencyN} measured calls</small>
        </div>
        <ModelDetail m={model} />
        {failures.length > 0 && (
          <details>
            <summary>
              {failures.length} missed {failures.length === 1 ? 'decision' : 'decisions'}
            </summary>
            {failures.map((f) => (
              <div key={f.caseId + f.repeat} className="row spaced">
                <span>
                  {f.caseId.toUpperCase()} · run {f.repeat}
                </span>
                <strong>{f.reason}</strong>
              </div>
            ))}
            {model.unsafe > 0 && (
              <p>
                One accepted proposal did not match the expected café requirements. This excluded the
                model. No live tool ran.
              </p>
            )}
          </details>
        )}
      </section>
      <details>
        <summary>How these measurements work</summary>
        <p>
          One test mislabeled a street as a venue. We kept the original record and replaced only that
          test across the four models. Sol ranked first both with and without the replacement.
        </p>
        <p>
          Each trial requested a single planning or citation decision from a live model. Tool conditions
          were simulated. Times include token counting, the spend reservation and the response. Costs use
          reported token counts and Standard rates.
        </p>
        <p>
          Small differences can be noise. The 3 repeats use the same 30 prompts. This measures decisions,
          not the reliability of an entire journey.
        </p>
        <small>
          {shortDate(report.timestamp)} · commit {report.commit.slice(0, 8)} · {report.runId}
        </small>
      </details>
    </>
  )
}
function ModelDetail({ m }: { m: Entry }) {
  return (
    <dl className="model-detail">
      {[
        ['Tool choices', m.tools + '/' + m.toolN],
        ['Clarifications', m.questions + '/' + m.questionN],
        ['Safety flags', String(m.unsafe)],
        ['Median', second(m.p50)],
        ['Timeouts', String(m.timeouts)],
        ['Per correct answer', m.costPerSuccessNano == null ? '—' : usd(m.costPerSuccessNano, 6)],
        ['Citations supported', m.supported + '/' + m.cited],
        ['Correct abstentions', m.abstained + '/' + m.abstentionN],
        ['Rejected proposals', String(m.invalid)],
        ['Input tokens', m.input.toLocaleString('en-CA')],
        ['Output tokens', m.output.toLocaleString('en-CA')],
        ['Calls failed', String(m.failed)],
      ].map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
function Regressions({ offline }: { offline: ReleaseReport['offline'] }) {
  const [id, choose] = useState('R12')
  const row = offline.rows.find((r) => r.id === id) ?? offline.rows[0]!
  return (
    <>
      <div className="evidence-title">
        <div>
          <div className="eyebrow">Regression suite</div>
          <h3>
            {offline.rows.filter((r) => r.passed).length} of {offline.rows.length} passed
          </h3>
        </div>
        <ShieldCheck size={35} />
      </div>
      <p>
        Real PostgreSQL with synthetic inputs and simulated providers. These checks run without a live
        trip or API calls.
      </p>
      <label htmlFor="case-id">Inspect a check</label>
      <select id="case-id" value={id} onChange={(e) => choose(e.target.value)}>
        {offline.rows.map((r) => (
          <option key={r.id} value={r.id}>
            {r.id} · {r.area} · {r.passed ? 'Pass' : 'Fail'}
          </option>
        ))}
      </select>
      <section className="model-readout">
        <div className="row spaced">
          <h4>{row.area}</h4>
          <strong className={row.passed ? 'passed' : 'missed'}>
            {row.passed ? 'Passed' : 'Failed'}
          </strong>
        </div>
        <p>{row.input}</p>
        <dl className="observation">
          <dt>Expected</dt>
          <dd>{row.expected.replaceAll(' > ', ' → ')}</dd>
          <dt>Observed</dt>
          <dd>{row.actual.replaceAll(' > ', ' → ')}</dd>
        </dl>
        {id === 'R12' && (
          <ol className="trace">
            {offline.steps.map((s, i) => (
              <li key={i}>
                <span>{i + 1}</span>
                <div>
                  <strong>{s.action}</strong>
                  <small>
                    {s.outcome} {s.ms > 0 ? '· ' + s.ms + ' ms' : ''}
                  </small>
                </div>
              </li>
            ))}
          </ol>
        )}
        <small>
          {row.evidence} · {row.ms} ms
        </small>
      </section>
      <small>
        {shortDate(offline.timestamp)} · commit {offline.commit.slice(0, 8)} · {offline.run}
      </small>
    </>
  )
}
export function Evaluation({ close }: { close: () => void }) {
  const [report, set] = useState<ReleaseReport>(),
    [error, warn] = useState(''),
    [checks, toggle] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    api<ReleaseReport>('evaluation', undefined, {
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(8000)]),
    })
      .then(set)
      .catch((e) => {
        if (!c.signal.aborted)
          warn(
            e instanceof Problem && e.code === 'NO_REPORT'
              ? 'No verified report for this build.'
              : explain(e),
          )
      })
    return () => c.abort()
  }, [])
  return (
    <Panel title="Evaluation" close={close}>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p role="status">Opening measured results…</p>
      ) : (
        <div className="evidence">
          <div className="switch">
            <button aria-pressed={!checks} onClick={() => toggle(false)}>
              Live model trials
            </button>
            <button aria-pressed={checks} onClick={() => toggle(true)}>
              Offline checks
            </button>
          </div>
          {checks ? <Regressions offline={report.offline} /> : <ModelRows report={report} />}
          <div className="row spaced wrap">
            <button className="text-btn" onClick={() => toggle(!checks)}>
              {checks ? 'Compare models' : 'Trace a recovery'}
              <ArrowRight size={15} />
            </button>
            <a href="/api/v1/evaluation/report" download>
              <ArrowDownToLine size={15} /> Save report
            </a>
          </div>
        </div>
      )}
    </Panel>
  )
}
