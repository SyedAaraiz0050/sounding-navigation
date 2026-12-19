import { z } from 'zod'
import { stopLimit, tripOnly, scopeWarning, scopePause } from './trip'

export const sampleRate = 24000
export const secondsPerTurn = 24
export const audioLimit = secondsPerTurn * sampleRate * 2
export const voiceStage = z.enum([
  'origin',
  'plan',
  'change',
  'choose',
  'review',
  'revision',
  'blocked',
  'active',
])
export type VoiceStage = z.infer<typeof voiceStage>
export const voiceAction = z.enum([
  'origin',
  'request',
  'choose',
  'confirm',
  'discard',
  'widen',
  'status',
  'end',
  'unclear',
  'scope',
  'limit',
])
export const replies = {
  origin: 'Got your starting point. Where would you like to go?',
  request: 'I’ll check that trip. You’ll choose the places before we start.',
  change: 'I’ll check that change. Your current trip stays as it is until you confirm.',
  choose: 'I’ll check that choice.',
  confirm: 'I’ll submit your confirmation now.',
  discard: 'I’ll leave the trip unchanged.',
  widen: 'I’ll search a wider area.',
  end: 'I’ll stop listening now.',
  scope: tripOnly,
  warn: scopeWarning,
  pause: scopePause,
  limit: stopLimit,
  unclear: 'I didn’t catch that. Please say it again.',
  needOrigin: 'Please tell me your starting address or landmark.',
  needPlan: 'Where would you like to go? You can include stops along the way.',
  needChoice: 'When parked, check the map and say the option number, or tap a place.',
  correction: 'Please check the suggested spelling while parked. Tap the correct address to continue.',
  empty: 'I couldn’t find a verified match. Try another name or a wider search.',
  failed: 'I couldn’t complete that step. Your trip hasn’t changed.',
  started: 'Your trip is active. You can ask me to add a stop.',
  applied: 'Your change is confirmed.',
  muted: 'I’m stopping voice now.',
  retry: 'Please include the place and any stops in your next request.',
  needConfirm: 'Review the route while parked. To approve it, say confirm trip.',
  needRevision: 'Your current trip is unchanged. To approve the update, say confirm change.',
  blocked: 'I can’t apply this route yet. Please review the requirements while parked.',
  active: 'Your trip is active. What would you like to change?',
} as const
export type Reply = keyof typeof replies
export type VoiceTurn = {
  action: z.infer<typeof voiceAction>
  reply: Reply
  words?: string
  origin?: string
  choice?: number
}
export type Spoken = VoiceTurn & {
  pcm: string
  proof?: { scope: 'allow' | 'discover'; expires: number; seal: string }
}
