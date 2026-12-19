import type { Pool } from 'pg'
import { z } from 'zod'
import { type Usage, type Model, rateCard, usageSchema } from './money'
export type Stage =
  | 'geocode_place'
  | 'reverse_geocode'
  | 'search_nearby_places'
  | 'compute_route'
  | 'estimate_stop_duration'
  | 'lookup_arrival'
  | 'propose_trip_v1'
  | 'select_claims'
  | 'embed'
  | 'confirm'
  | 'scope_review'
  | 'place_category'
  | 'voice_turn'
  | 'recover'
export type Outcome =
  'ok' | 'blocked' | 'invalid' | 'timeout' | 'refused' | 'empty' | 'unavailable' | 'abstain'
export type Event = {
  stage: Stage
  outcome: Outcome
  elapsed: number
  attempt?: number
  model?: Model
  hash?: string
  usage?: Usage
  cost?: number
}
const safeEvent = z.object({
  stage: z.enum([
    'geocode_place',
    'reverse_geocode',
    'search_nearby_places',
    'compute_route',
    'estimate_stop_duration',
    'lookup_arrival',
    'propose_trip_v1',
    'select_claims',
    'embed',
    'confirm',
    'scope_review',
    'place_category',
    'voice_turn',
    'recover',
  ]),
  outcome: z.enum(['ok', 'blocked', 'invalid', 'timeout', 'refused', 'empty', 'unavailable', 'abstain']),
  elapsed: z.number().nonnegative().max(2147483647).transform(Math.round),
  attempt: z.int().min(1).max(11).default(1),
  model: z.enum(Object.keys(rateCard) as [Model, ...Model[]]).optional(),
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
    .catch(undefined),
  usage: usageSchema.optional(),
  cost: z.int().nonnegative().optional(),
})
export function sanitize(e: Event) {
  const v = safeEvent.safeParse(e)
  return v.success
    ? v.data
    : {
        stage: 'recover' as const,
        outcome: 'invalid' as const,
        elapsed: 0,
        attempt: 1,
        usage: undefined,
        cost: undefined,
        model: undefined,
        hash: undefined,
      }
}
export async function trace(pool: Pool, e: Event) {
  const v = sanitize(e)
  await pool.query(
    'insert into evaluation_events(stage,outcome,elapsed_ms,attempt,model,prompt_hash,tokens,cost_nano) values($1,$2,$3,$4,$5,$6,$7,$8)',
    [v.stage, v.outcome, v.elapsed, v.attempt, v.model, v.hash, v.usage, v.cost],
  )
}
