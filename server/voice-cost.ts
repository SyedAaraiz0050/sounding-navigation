import { z } from 'zod'
import { requireThat } from './fault'

export const voiceModel = 'gpt-realtime-2.1-mini'
export const voiceCap = 384
// Standard USD per million tokens scaled to integer nanodollars per token.
// https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini
const rates = {
  text: 600,
  cachedText: 60,
  audio: 10000,
  cachedAudio: 300,
  textOut: 2400,
  audioOut: 20000,
}
// One bounded utterance, a single tool call and one spoken reply. Recount
// both complete contexts, at uncached rates and all output as audio.
export const turnBound = 2 * (8192 * rates.text + 2048 * rates.audio + voiceCap * rates.audioOut)
const n = z.int().nonnegative()
const parts = z.object({ text_tokens: n, audio_tokens: n, image_tokens: z.literal(0).optional() })
export const responseUsage = z
  .object({
    total_tokens: n,
    input_tokens: n,
    output_tokens: n.max(voiceCap),
    input_token_details: parts.extend({ cached_tokens: n, cached_tokens_details: parts.optional() }),
    output_token_details: parts,
  })
  .superRefine((v, ctx) => {
    const i = v.input_token_details,
      o = v.output_token_details
    const c = i.cached_tokens_details
    if (
      !v.input_tokens ||
      v.output_tokens + v.input_tokens !== v.total_tokens ||
      i.text_tokens > 8192 ||
      i.audio_tokens > 2048 ||
      i.audio_tokens + i.text_tokens !== v.input_tokens ||
      o.audio_tokens + o.text_tokens !== v.output_tokens ||
      (c?.audio_tokens ?? 0) + (c?.text_tokens ?? 0) !== i.cached_tokens ||
      (c?.text_tokens ?? 0) > i.text_tokens ||
      (c?.audio_tokens ?? 0) > i.audio_tokens
    )
      ctx.addIssue({ code: 'custom', message: 'Unrecognized voice usage' })
  })
export type VoiceUsage = z.infer<typeof responseUsage>
export function voiceCost(segments: unknown) {
  const usage = z.array(responseUsage).min(1).max(2).parse(segments)
  const cost = usage.reduce((sum, v) => {
    const i = v.input_token_details,
      o = v.output_token_details,
      c = i.cached_tokens_details
    const ct = c?.text_tokens ?? 0,
      ca = c?.audio_tokens ?? 0
    return (
      sum +
      (i.text_tokens - ct) * rates.text +
      ct * rates.cachedText +
      (i.audio_tokens - ca) * rates.audio +
      ca * rates.cachedAudio +
      o.text_tokens * rates.textOut +
      o.audio_tokens * rates.audioOut
    )
  }, 0)
  requireThat(cost > 0 && cost <= turnBound, 'ACCOUNTING_ERROR', 503)
  return cost
}
