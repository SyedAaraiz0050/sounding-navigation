import OpenAI from 'openai'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import {
  type Bucket,
  type Grant,
  type Planner,
  type Usage,
  candidates,
  checkGrant,
  embedding,
  expiry,
  reserve,
  settle,
  usageSchema,
} from './money'
import { Fault, requireThat } from './fault'
import { tx, type DB } from './db'
import { beforeCall, recordHealth, type Context } from './quota'
import {
  instructions,
  evidenceInstructions,
  tool,
  format,
  promptHash,
  type ContextInput,
  type EvidenceInput,
} from './contract'
import { trace } from './telemetry'
import { discoveryFormat, discoveryPrompt, discoveryHash } from './discovery'
import { reviewFormat, reviewPrompt, reviewModel, scopeHash, type ScopeQuery } from './screen'

export type Decision = { kind: 'trip'; input: ContextInput } | { kind: 'evidence'; input: EvidenceInput }
type Input =
  Decision | { kind: 'screen'; input: ScopeQuery } | { kind: 'discover'; input: { text: string } }
export type Result = {
  output: unknown
  model: string
  usage: Usage
  cost: number
  elapsed: number
  modelMs: number
  inputs: number
  requestId: string | null
  status: 'ok' | 'incomplete' | 'invalid'
}
type Trial = { run: string; caseId: string; repeat: number }
type Dispatch = { bucket: Bucket; key: string; id?: Context; trial?: Trial }
type Settings = { key: string; project: string; organization?: string; grant: Grant }
export function settings(env: NodeJS.ProcessEnv): Settings {
  return {
    key: env.OPENAI_API_KEY ?? '',
    project: env.OPENAI_PROJECT_ID ?? '',
    organization: env.OPENAI_ORG_ID || undefined,
    grant: {
      enabled: env.AI_ENABLED === 'true',
      until: Math.min(expiry, Date.parse(env.REVIEW_END || new Date(expiry).toISOString())),
      verifiedRates: env.RATE_CARD ?? '',
      limitNano: Number(env.GRANT_CAP_NANO),
    },
  }
}
export function requestFor(model: Planner, decision: Input) {
  const shared = { model, input: JSON.stringify(decision.input), reasoning: { effort: 'low' as const } }
  if (decision.kind === 'discover')
    return { ...shared, instructions: discoveryPrompt, text: { format: discoveryFormat } }
  if (decision.kind === 'screen')
    return { ...shared, instructions: reviewPrompt, text: { format: reviewFormat } }
  return decision.kind === 'trip'
    ? {
        ...shared,
        instructions,
        tools: [tool],
        parallel_tool_calls: false,
        tool_choice: { type: 'function' as const, name: tool.name },
      }
    : { ...shared, instructions: evidenceInstructions, text: { format } }
}
export function parseUsage(u: unknown) {
  const parsed = z
    .object({
      input_tokens: z.int(),
      output_tokens: z.int(),
      input_tokens_details: z.object({ cached_tokens: z.int(), cache_write_tokens: z.int() }),
    })
    .parse(u)
  return usageSchema.parse({
    input: parsed.input_tokens,
    output: parsed.output_tokens,
    read: parsed.input_tokens_details.cached_tokens,
    write: parsed.input_tokens_details.cache_write_tokens,
  })
}
export function safeError(e: unknown) {
  if (e instanceof Fault) return e.code
  if (e instanceof OpenAI.APIError)
    return 'API_' + (e.status ?? 'NETWORK') + (e.param && /^[a-z_]+$/.test(e.param) ? '_' + e.param : '')
  if (e instanceof z.ZodError) return 'INVALID_RESPONSE'
  return e instanceof Error && /timeout|abort/i.test(e.name) ? 'AI_TIMEOUT' : 'AI_UNAVAILABLE'
}
function upstreamBackoff(e: unknown) {
  if (!(e instanceof OpenAI.APIError)) return
  const wait = e.headers?.get('retry-after')
  if (!wait) return e.status === 429 ? 60 : undefined
  const delay = Number(wait) || Math.ceil((Date.parse(wait) - Date.now()) / 1000)
  return Number.isFinite(delay) ? Math.min(86400, Math.max(60, Math.ceil(delay))) : 60
}
export class Inference {
  private readonly client: OpenAI
  constructor(
    private pool: Pool,
    private config: Settings,
    send?: typeof fetch,
  ) {
    checkGrant(config.grant)
    requireThat(config.key.startsWith('sk-') && config.project.startsWith('proj_'), 'AI_DISABLED', 503)
    this.client = new OpenAI({
      apiKey: config.key,
      project: config.project,
      organization: config.organization ?? null,
      baseURL: 'https://api.openai.com/v1',
      fetch: send,
      maxRetries: 0,
      timeout: 8500,
      logLevel: 'off',
      fetchOptions: { redirect: 'error' },
    })
  }
  async check() {
    const { response, data } = await this.client.models.list().withResponse()
    requireThat(response.headers.get('openai-project') === this.config.project, 'PROJECT_MISMATCH', 503)
    return [...candidates, embedding].filter((m) => data.data.some((row) => row.id === m))
  }
  private async allocate(db: DB, model: Planner | typeof embedding, d: Dispatch, optional: boolean) {
    requireThat((d.bucket === 'benchmark') === !!d.trial && (!d.trial || !d.id), 'METER_SCOPE', 503)
    if (d.bucket === 'hosted') requireThat(d.id?.scope === 'review', 'METER_SCOPE', 503)
    if (d.id) {
      requireThat((d.id.scope === 'review') === (d.bucket === 'hosted'), 'METER_SCOPE', 503)
      await beforeCall(db, d.id, model === embedding ? 'embeddings' : 'ai')
    }
    const held = await reserve(db, this.config.grant, d.bucket, d.key, model, optional)
    if (d.trial) {
      const { run, caseId, repeat } = d.trial
      await db.query(
        'insert into trials(run,model,case_id,repeat,reserved_key) values($1,$2,$3,$4,$5)',
        [run, model, caseId, repeat, d.key],
      )
    }
    if (held.alert) console.warn('Budget threshold reached', d.bucket)
    return held
  }
  async count(model: Planner, decision: Input, signal = AbortSignal.timeout(8000)) {
    checkGrant(this.config.grant)
    const req = requestFor(model, decision)
    const { data, response } = await this.client.responses.inputTokens
      .count(req, { signal })
      .withResponse()
    requireThat(response.headers.get('openai-project') === this.config.project, 'PROJECT_MISMATCH', 503)
    requireThat(
      Number.isSafeInteger(data.input_tokens) && data.input_tokens > 0 && data.input_tokens <= 4000,
      'TOKEN_LIMIT',
      422,
      'manual_entry',
    )
    return data.input_tokens
  }
  async call(
    model: Planner,
    decision: Input,
    d: Dispatch,
    signal = AbortSignal.timeout(8500),
  ): Promise<Result> {
    const start = performance.now()
    const screening = decision.kind === 'screen'
    const stage = screening
      ? 'scope_review'
      : decision.kind === 'discover'
        ? 'place_category'
        : decision.kind === 'trip'
          ? 'propose_trip_v1'
          : 'select_claims'
    const fingerprint = screening ? scopeHash : decision.kind === 'discover' ? discoveryHash : promptHash
    if (screening) requireThat(model === reviewModel && !d.trial, 'METER_SCOPE', 503)
    requireThat(candidates.includes(model), 'UNKNOWN_MODEL', 503)
    let sent = false
    try {
      signal.throwIfAborted()
      // Gate live user data before even the input counter sees it. The frozen
      // benchmark used a separate synthetic-only tokenizer preflight.
      if (!d.trial)
        await tx(this.pool, (db) => this.allocate(db, model, d, decision.kind === 'evidence'))
      const inputs = await this.count(model, decision, signal)
      signal.throwIfAborted()
      if (d.trial) await tx(this.pool, (db) => this.allocate(db, model, d, false))
      const begin = performance.now()
      checkGrant(this.config.grant)
      signal.throwIfAborted()
      sent = true
      const request = {
        ...requestFor(model, decision),
        service_tier: 'default' as const,
        store: false,
        max_output_tokens: screening ? 64 : decision.kind === 'discover' ? 160 : 700,
      }
      const { data, response, request_id } = await this.client.responses
        .create(request, { signal })
        .withResponse()
      const done = performance.now()
      requireThat(
        response.headers.get('openai-project') === this.config.project,
        'PROJECT_MISMATCH',
        503,
      )
      requireThat(data.model === model || data.model.startsWith(model + '-'), 'MODEL_MISMATCH', 503)
      requireThat(!data.service_tier || data.service_tier === 'default', 'PRICE_MISMATCH', 503)
      const usage = parseUsage(data.usage)
      const cost = await settle(this.pool, d.bucket, d.key, usage)
      let output: unknown = null
      if (data.status === 'completed') {
        const choices = data.output.filter((item) => item.type !== 'reasoning')
        const only = choices.length === 1 ? choices[0] : null
        try {
          if (decision.kind === 'trip' && only?.type === 'function_call' && only.name === tool.name)
            output = JSON.parse(only.arguments)
          if (
            decision.kind !== 'trip' &&
            only?.type === 'message' &&
            only.content.every((c) => c.type === 'output_text')
          )
            output = JSON.parse(data.output_text)
        } catch {
          output = null
        }
      }
      const status = data.status === 'incomplete' ? 'incomplete' : output ? 'ok' : 'invalid'
      const elapsed = Math.round(done - start)
      if (d.id) await recordHealth(this.pool, 'ai', true).catch(() => {})
      if (!d.trial)
        await trace(this.pool, {
          stage,
          outcome: status === 'ok' ? 'ok' : 'invalid',
          model,
          hash: fingerprint,
          usage,
          cost,
          elapsed,
        })
      return {
        status,
        output,
        model: data.model,
        inputs,
        usage,
        cost,
        elapsed,
        modelMs: Math.round(done - begin),
        requestId: request_id ?? null,
      }
    } catch (e) {
      if (d.id && !(e instanceof Fault))
        await recordHealth(this.pool, 'ai', false, upstreamBackoff(e)).catch(() => {})
      if (!d.trial)
        await trace(this.pool, {
          stage,
          outcome: signal.aborted ? 'timeout' : 'unavailable',
          elapsed: performance.now() - start,
          model,
          hash: fingerprint,
        }).catch(() => {})
      if (signal.aborted) throw new Fault('AI_TIMEOUT', 503, 'manual_entry')
      if (sent && e instanceof z.ZodError) throw new Fault('ACCOUNTING_UNKNOWN', 503, 'manual_entry')
      throw e
    }
  }
  async embed(
    text: string,
    bucket: Exclude<Bucket, 'benchmark'>,
    id?: Context,
    key: string = randomUUID(),
  ) {
    // Each byte is an upper bound for one token. Only neutral topics or reviewed public summaries.
    requireThat(text.length && Buffer.byteLength(text, 'utf8') <= 128, 'EMBEDDING_SIZE')
    const start = performance.now()
    await tx(this.pool, (db) => this.allocate(db, embedding, { bucket, key, id }, true))
    checkGrant(this.config.grant)
    try {
      const { data: r, response } = await this.client.embeddings
        .create(
          { model: embedding, input: text, encoding_format: 'float' },
          { signal: AbortSignal.timeout(2800) },
        )
        .withResponse()
      requireThat(
        response.headers.get('openai-project') === this.config.project && r.model === embedding,
        'PROJECT_MISMATCH',
        503,
      )
      const usage = usageSchema.parse({ input: r.usage.total_tokens, read: 0, write: 0, output: 0 })
      const cost = await settle(this.pool, bucket, key, usage)
      await trace(this.pool, {
        stage: 'embed',
        outcome: 'ok',
        elapsed: performance.now() - start,
        model: embedding,
        usage,
        cost,
      })
      const vector = z.array(z.number()).length(1536).parse(r.data[0]?.embedding)
      if (id) await recordHealth(this.pool, 'embeddings', true).catch(() => {})
      return vector
    } catch (e) {
      if (id) await recordHealth(this.pool, 'embeddings', false, upstreamBackoff(e)).catch(() => {})
      await trace(this.pool, {
        stage: 'embed',
        outcome: 'unavailable',
        elapsed: performance.now() - start,
        model: embedding,
      }).catch(() => {})
      throw e
    }
  }
}
