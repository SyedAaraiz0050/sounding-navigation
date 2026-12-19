import type { Express } from 'express'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { clearance, reviewed } from './voice'
import { overLimit } from './scope'
import { messages, checkScope, refusal, unrelated } from './abuse'
import { inputStop, place, slot, stopLimit, type Plan, type Stop } from '../domain/trip'
import { activityPlan, simpleOuting } from './discovery'
import { disposition, reviewModel, type Disposition, type ScopeQuery } from './screen'
import { Inference, safeError, settings } from './openai'
import { candidates, type Planner } from './money'
import { type Selector } from './knowledge'
import { validateProposal, selection, questions, promptHash, type ContextInput } from './contract'
import {
  type Config,
  browserSession,
  claimRead,
  precondition,
  reqKey,
  revision,
  type Res,
} from './security'
import { type Context, own, heavy } from './quota'
import { verifyContext } from './context-checks'
import { authentic, getTrip, writeDraft } from './journeys'
import { trace } from './telemetry'
import { tx } from './db'
import { Fault, requireThat } from './fault'

export interface Agent extends Selector {
  screen: (id: Context, query: ScopeQuery, signal: AbortSignal) => Promise<Disposition>
  discover: (id: Context, text: string, signal: AbortSignal) => Promise<unknown>
  propose: (id: Context, context: ContextInput, signal: AbortSignal) => Promise<unknown>
}
export function liveAgent(c: Config): Agent | undefined {
  const model = process.env.PLANNER_MODEL as Planner
  if (
    !candidates.includes(model) ||
    model !== 'gpt-6.2-sol' ||
    process.env.APPROVED_PROMPT_HASH !== promptHash
  )
    return
  let client: Inference
  try {
    client = new Inference(c.pool, settings(process.env))
  } catch {
    return
  }
  const bucket = c.scope === 'review' ? 'hosted' : 'development'
  return {
    async screen(id, input, signal) {
      const result = await client.call(
        reviewModel,
        { kind: 'screen', input },
        { bucket, key: randomUUID(), id },
        AbortSignal.any([signal, AbortSignal.timeout(3600)]),
      )
      requireThat(result.status === 'ok', 'AI_INCOMPLETE', 503, 'manual_entry')
      return disposition.parse(result.output).decision
    },
    async discover(id, text, signal) {
      const result = await client.call(
        model,
        { kind: 'discover', input: { text } },
        { bucket, key: randomUUID(), id },
        signal,
      )
      requireThat(result.status === 'ok', 'AI_INCOMPLETE', 503, 'manual_entry')
      return result.output
    },
    async propose(id, input, signal) {
      const result = await client.call(
        model,
        { kind: 'trip', input },
        { bucket, key: randomUUID(), id },
        signal,
      )
      requireThat(result.status === 'ok', 'AI_INCOMPLETE', 503, 'manual_entry')
      return result.output
    },
    async select(id, topic, claims) {
      const result = await client.call(
        model,
        {
          kind: 'evidence',
          input: {
            topic,
            passages: claims.map((c) => ({ id: c.id, text: c.summary + ' ' + c.passage })),
          },
        },
        { bucket, id, key: randomUUID() },
        AbortSignal.timeout(4300),
      )
      const v = selection.parse(result.output)
      return v.decision === 'cite' && v.reasonCode === 'supported' ? v.claimIds : []
    },
    // With two or fewer eligible units, lexical filtering tied the vector experiment.
    // The comparison is reproducible through scripts/compare-retrieval.ts.
  }
}
export function priorInput(prior: Plan) {
  return {
    prior: prior.stops.map((s) => ({ slot: s.slot, kind: s.kind })),
    hasDeadline: prior.deadline !== null,
  }
}
export async function interpret(
  ai: Agent,
  id: Context,
  ctx: ContextInput,
  origin: Stop,
  now: number,
  previous: Plan | undefined,
  signal: AbortSignal,
  checked?: 'allow' | 'discover',
) {
  if (unrelated(ctx.text) || unrelated(origin.query)) throw new Fault('UNSAFE_REQUEST')
  if (overLimit(ctx.text)) throw new Fault('STOP_LIMIT')
  const decision =
    checked ??
    (await ai.screen(id, { text: ctx.text, context: previous ? 'amendment' : 'new_trip' }, signal))
  signal.throwIfAborted()
  requireThat(decision !== 'reject', 'UNSAFE_REQUEST')
  requireThat(decision === 'allow' || decision === 'discover', 'ACTIVITY_UNCLEAR')
  if (!previous && decision === 'discover' && simpleOuting(ctx.text)) {
    const category = await ai.discover(id, ctx.text, signal)
    signal.throwIfAborted()
    return {
      intent: 'plan',
      plan: activityPlan(category, ctx.text, origin),
      actions: ['search_nearby_places', 'compute_route'],
      clarify: null,
    }
  }
  const raw = await ai.propose(id, ctx, signal)
  signal.throwIfAborted()
  const proposal = validateProposal(raw, ctx, origin, now, previous)
  if (proposal.plan) {
    requireThat(
      proposal.plan.stops.every((s) => !unrelated(s.query)),
      'UNSAFE_REQUEST',
    )
    verifyContext(ctx.text, proposal.plan, previous)
  }
  return proposal
}
export function agent(app: Express, c: Config, ai?: Agent) {
  app.post('/api/v1/interpret', async (req, res: Res) => {
    const b = z
      .strictObject({
        journey: z.uuid(),
        origin: z.string().trim().min(1).max(160),
        text: z.string().trim().min(1).max(800),
        gps: z.boolean(),
        amend: z.boolean(),
        proof: clearance.optional(),
        replace: z.strictObject({ draft: z.uuid(), version: z.int().positive() }).optional(),
        selected: z.partialRecord(slot, place.extend({ seal: z.string().max(128) })),
      })
      .parse(req.body)
    const id = { ...browserSession(res), journey: b.journey, recovery: false }
    const now = Date.now()
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8500)])
    requireThat(ai && c.aiEnabled && now < c.expires, 'AI_DISABLED', 503, 'manual_entry')
    await checkScope(c.pool, id)
    const previous = await tx(c.pool, async (db) => {
      await own(db, id, b.journey)
      const existing = (
        await db.query('select id,version,base from drafts where journey=$1 and expires>now()', [
          b.journey,
        ])
      ).rows[0]
      if (existing || b.replace) {
        requireThat(
          existing && b.replace && existing.id === b.replace.draft,
          'DRAFT_EXISTS',
          409,
          'refresh',
        )
        revision(b.replace.version, existing.version)
        requireThat(!!existing.base === b.amend, 'STALE_REVISION', 409, 'refresh')
      }
      if (!b.amend) return undefined
      const t = await getTrip(db, id)
      revision(precondition(req), t.revision)
      return t
    })
    const origin =
      previous?.plan.stops[0] ??
      inputStop(
        'start',
        b.gps ? 'Current location' : b.origin,
        b.gps ? 'gps' : /^\d/.test(b.origin) ? 'address' : 'venue',
      )
    const ctx: ContextInput = {
      text: b.text,
      hasOrigin: true,
      ...(previous ? priorInput(previous.plan) : {}),
    }
    await claimRead(c, req, res)
    try {
      const result = await heavy(c.pool, id, 'ai', () =>
        interpret(
          ai,
          id,
          ctx,
          origin,
          now,
          previous?.plan,
          signal,
          reviewed(c, id, b.text, b.amend, b.proof),
        ),
      )
      signal.throwIfAborted()
      if (!result.plan) {
        if (result.intent === 'refuse') {
          const reason = await refusal(c.pool, id)
          return res.json({ clarify: messages[reason], reason })
        }
        if (result.intent === 'limit') return res.json({ clarify: stopLimit, reason: 'limit' })
        if (result.intent === 'manual') throw new Fault('USE_EDITOR', 422, 'manual_entry')
        return res.json({ clarify: questions[result.clarify ?? 'destination'] })
      }
      if (result.clarify && result.clarify !== 'destination')
        return res.json({ clarify: questions[result.clarify] })
      const p = result.plan
      const d = await tx(c.pool, async (db) => {
        signal.throwIfAborted()
        // Replace only the active tab's exact draft. A changed query invalidates
        // its prior choice seal, even if both stops happened to use the same slot.
        const selected = b.replace
          ? Object.fromEntries(
              p.stops.flatMap((s) =>
                authentic(c, id, s, b.selected[s.slot]) ? [[s.slot, b.selected[s.slot]]] : [],
              ),
            )
          : b.selected
        const proposal = await writeDraft(
          db,
          c,
          id,
          {
            journey: b.journey,
            plan: p,
            selected,
            explicitEdit: !!b.replace && !previous,
            reason: b.amend ? 'edit' : 'plan',
          },
          b.replace ?? (previous ? { version: previous.revision } : undefined),
        )
        // Only the browser that issued this interpretation may recover its exact draft
        // after a lost response. Store identifiers only. Never re-dispatch the model.
        await db.query(
          'update mutation_receipts set result=$3 where owner=$1 and key=$2 and status is null',
          [
            id.owner,
            reqKey(req),
            { proposal: proposal.id, journey: b.journey, version: proposal.version },
          ],
        )
        signal.throwIfAborted()
        return proposal
      })
      return res.json({
        draft: d,
        actions: result.actions,
        clarify: result.clarify ? questions[result.clarify] : null,
      })
    } catch (e) {
      await trace(c.pool, {
        stage: 'propose_trip_v1',
        outcome: signal.aborted ? 'timeout' : 'blocked',
        elapsed: Date.now() - now,
        hash: promptHash,
      }).catch(() => {})
      if (signal.aborted || safeError(e) === 'AI_TIMEOUT')
        throw new Fault('AI_TIMEOUT', 503, 'manual_entry')
      const unavailable =
        e instanceof Fault
          ? ['AI_INCOMPLETE', 'AI_UNAVAILABLE'].includes(e.code)
          : safeError(e).startsWith('API_')
      if (unavailable) throw new Fault('AI_UNAVAILABLE', 503, 'manual_entry')
      if (
        e instanceof Fault &&
        [
          'AI_LIMIT',
          'AI_DISABLED',
          'SERVICE_COOLDOWN',
          'BUSY',
          'SLOW_DOWN',
          'STALE_REVISION',
          'DRAFT_EXISTS',
          'DRAFT_EXPIRED',
          'USE_EDITOR',
        ].includes(e.code)
      )
        throw e
      if (e instanceof Fault && e.code === 'DURATION_MISMATCH')
        return res.json({ clarify: 'How many minutes should we allow at each stop?' })
      if (e instanceof Fault && ['BAD_REFERENCE', 'CATEGORY_MISMATCH', 'UNGROUNDED'].includes(e.code))
        return res.json({
          clarify: 'Which places should I use, in order? Include a street or landmark for each stop.',
        })
      if (
        e instanceof Fault &&
        ['WRONG_TARGET', 'MISSING_REQUIREMENT', 'REQUIREMENT_MISMATCH'].includes(e.code)
      )
        return res.json({ clarify: questions.requirement })
      if (e instanceof Fault && e.code === 'UNSAFE_REQUEST') {
        const reason = await refusal(c.pool, id)
        return res.json({ clarify: messages[reason], reason })
      }
      if (e instanceof Fault && e.code === 'MISSING_STOP')
        return res.json({
          clarify: 'I couldn’t match one of your stops. Which address or place should I include?',
        })
      if (e instanceof Fault && e.code === 'ACTIVITY_UNCLEAR')
        return res.json({
          clarify: 'What type of place are you looking for, or where would you like to go?',
        })
      if (e instanceof Fault && e.code === 'STOP_LIMIT')
        return res.json({ clarify: stopLimit, reason: 'limit' })
      if (e instanceof Fault && e.code === 'CHECK_RETURN')
        return res.json({ clarify: 'Where should we stop before returning to your starting point?' })
      if (e instanceof Fault && e.code === 'STOP_ORDER') return res.json({ clarify: questions.order })
      if (e instanceof Fault && e.code === 'CLARIFY_TIME') return res.json({ clarify: questions.time })
      throw new Fault('USE_EDITOR', 422, 'manual_entry')
    }
  })
}
