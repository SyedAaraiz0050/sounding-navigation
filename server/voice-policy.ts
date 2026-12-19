import { z } from 'zod'
import { type VoiceStage, type VoiceTurn, voiceAction, type Reply } from '../domain/voice'
import { unrelated } from './abuse'
import { overLimit } from './scope'

export const command = z.strictObject({
  action: voiceAction,
  words: z.string().trim().max(800),
  origin: z.string().trim().max(160),
  choice: z.int().min(0).max(3),
})
export const stageCue: Record<VoiceStage, Reply> = {
  origin: 'needOrigin',
  plan: 'needPlan',
  change: 'needPlan',
  choose: 'needChoice',
  review: 'needConfirm',
  revision: 'needRevision',
  blocked: 'blocked',
  active: 'active',
}
const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[.!?,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const clarify: VoiceTurn = { action: 'unclear', reply: 'unclear' }
const refuse: VoiceTurn = { action: 'scope', reply: 'scope' }
export function voiceDecision(raw: unknown, stage: VoiceStage): VoiceTurn {
  const out = command.safeParse(raw)
  if (!out.success) return clarify
  const { action, words, origin, choice } = out.data
  const said = normalize(words)
  if (action === 'scope' || unrelated(words) || unrelated(origin)) return refuse
  if (action === 'limit' || overLimit(words)) return { action: 'limit', reply: 'limit' }
  if (!said || /[<>]|[\p{Cc}]/u.test(words)) return clarify
  if (action === 'unclear') return clarify
  if (
    action === 'end' &&
    /^(?:please )?(?:stop listening|stop voice|end voice|end conversation|goodbye|bye|that's all)$/.test(
      said,
    )
  )
    return { action, reply: 'end' }
  if (action === 'status') return { action, reply: stageCue[stage] }
  if (action === 'choose' && stage === 'choose') {
    const index = said.match(
      /^(?:(?:choose|pick|select|take|use|go with) )?(?:(?:option|number|choice|letter|the) )?(one|first|1|a|two|second|2|b|three|third|3|c)(?: one| option)?(?: please)?$/,
    )?.[1]
    const pos = index
      ? ['one first 1 a', 'two second 2 b', 'three third 3 c'].findIndex((options) =>
          options.split(' ').includes(index),
        ) + 1
      : 0
    if (pos && pos === choice) return { action, reply: 'choose', choice }
  }
  if (
    action === 'widen' &&
    stage === 'choose' &&
    /^(?:search (?:farther|further|wider|a wider area)|widen (?:the )?search)$/.test(said)
  )
    return { action, reply: 'widen' }
  if (action === 'confirm') {
    if (choice !== 0 || origin !== '' || /[?？]/u.test(words))
      return { action: 'unclear', reply: stageCue[stage] }
    if (
      (stage === 'review' && /^(?:please )?confirm (?:my |the |this )?trip(?: please)?$/.test(said)) ||
      (stage === 'revision' &&
        /^(?:please )?confirm (?:my |the |this )?changes?(?: please)?$/.test(said))
    )
      return { action, reply: 'confirm' }
    return { action: 'unclear', reply: stageCue[stage] }
  }
  if (
    action === 'discard' &&
    ['revision', 'change'].includes(stage) &&
    /^(?:keep (?:my |the )?(?:current|original) trip|discard (?:the )?changes?)$/.test(said)
  )
    return { action, reply: 'discard' }
  if (stage === 'origin') {
    // No inferred origin, guessed GPS consent or persistence of a voice recording.
    if (
      !origin ||
      !said.includes(normalize(origin)) ||
      /[\p{Cc}<>]/u.test(origin) ||
      /^(?:here|home|my location|current location|where i am|my house)$/.test(normalize(origin))
    )
      return { action: 'unclear', reply: 'needOrigin' }
    if (
      action === 'origin' &&
      /\b(?:take me|go to|head to|drive to|then|return to|stop at|back where|via)\b/.test(
        said.replace(normalize(origin), ''),
      )
    )
      return { action: 'request', reply: 'request', origin, words }
    if (action === 'origin') return { action, reply: 'origin', origin }
    if (action === 'request' && said !== normalize(origin))
      return { action, reply: 'request', words, origin }
  }
  if (action === 'request' && ['plan', 'active', 'change'].includes(stage))
    return { action, reply: stage === 'plan' ? 'request' : 'change', words }
  return { action: 'unclear', reply: stageCue[stage] }
}
