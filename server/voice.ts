import express, { type Express } from 'express'
import { z } from 'zod'
import { type VoiceTurn, audioLimit, voiceStage } from '../domain/voice'
import { type Config, mac, equal, type Res, browserSession, claimRead } from './security'
import { type Context, own, heavy } from './quota'
import { checkScope, refusal } from './abuse'
import { type Agent } from './agent'
import { type Realtime } from './realtime'
import { requireThat, Fault } from './fault'
import { tx } from './db'
import { scopeHash } from './screen'

export const clearance = z.strictObject({
  scope: z.enum(['allow', 'discover']),
  expires: z.int(),
  seal: z.string().length(43),
})
type Proof = z.infer<typeof clearance>
function sign(c: Config, id: Context, text: string, amend: boolean, v: Omit<Proof, 'seal'>) {
  return mac(
    c.secret,
    'voice-clearance',
    scopeHash,
    id.owner,
    id.journey,
    text,
    amend,
    v.scope,
    v.expires,
  )
}
// An utterance screened on the voice endpoint is bound to that exact request.
// A caller cannot promote an arbitrary request to a pre-cleared decision.
export function reviewed(c: Config, id: Context, text: string, amend: boolean, proof?: Proof) {
  if (proof && proof.expires > Date.now() && equal(proof.seal, sign(c, id, text, amend, proof)))
    return proof.scope
  return undefined
}
export type Talker = Pick<Realtime, 'turn'>
export function voice(app: Express, c: Config, ai?: Agent, realtime?: Talker) {
  // Audio parsing comes after session, CSRF, origin and API rate checks.
  app.post(
    '/api/v1/voice',
    express.json({ limit: (audioLimit * 4) / 3 + 4096, strict: true, inflate: false }),
    async (req, res: Res) => {
      requireThat(
        c.voiceEnabled && c.aiEnabled && ai && realtime && Date.now() < c.expires,
        'VOICE_UNAVAILABLE',
        503,
      )
      const b = z
        .strictObject({
          journey: z.uuid(),
          audio: z.string().max((audioLimit * 4) / 3),
          stage: voiceStage,
        })
        .parse(req.body)
      const id: Context = { ...browserSession(res), journey: b.journey, recovery: false }
      await tx(c.pool, (db) => own(db, id, b.journey))
      await checkScope(c.pool, id)
      await claimRead(c, req, res)
      const abort = new AbortController()
      res.once('close', () => abort.abort())
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(18000)])
      let proof: Proof | undefined
      async function vet(turn: VoiceTurn): Promise<VoiceTurn> {
        signal.throwIfAborted()
        if (turn.action === 'scope') return { action: 'scope', reply: await refusal(c.pool, id) }
        if (turn.action !== 'request' && turn.action !== 'origin') return turn
        const text = turn.words ?? turn.origin
        requireThat(text && ai, 'VOICE_UNVERIFIED', 503)
        const amend = b.stage === 'active' || b.stage === 'change'
        const scope = await ai.screen(
          id,
          {
            text,
            context: turn.action === 'origin' ? 'starting_point' : amend ? 'amendment' : 'new_trip',
          },
          signal,
        )
        if (scope === 'reject') return { action: 'scope', reply: await refusal(c.pool, id) }
        if (scope === 'clarify') return { action: 'unclear', reply: 'unclear' }
        if (turn.action === 'request') {
          const v = { scope, expires: Date.now() + 45000 }
          proof = { ...v, seal: sign(c, id, text, amend, v) }
        }
        return turn
      }
      try {
        const result = await heavy(c.pool, id, 'voice', () =>
          realtime.turn(
            { stage: b.stage, audio: b.audio },
            vet,
            { id, bucket: id.scope === 'review' ? 'hosted' : 'development' },
            signal,
          ),
        )
        signal.throwIfAborted()
        res.json({ ...result, proof })
      } catch (e) {
        if (e instanceof Fault) throw e
        throw new Fault('VOICE_UNAVAILABLE', 503)
      }
    },
  )
}
