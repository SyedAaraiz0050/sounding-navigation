import type { Pool } from 'pg'
import { tx } from './db'
import { tripOnly, scopeWarning, scopePause } from '../domain/trip'
import { Fault } from './fault'
import { guard, mark, serial, type Identity } from './quota'
import { obviousAbuse } from './scope'

// Strong signals only. A bare venue name (e.g. "Weather Station") needs a
// semantic decision. Never forward a free-form answer from either model.
export function unrelated(text: string) {
  const t = text
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return (
    obviousAbuse(t) ||
    /\b(?:weather(?!\s+(?:station|office|centre|center|museum|building)\b)|forecast|temperature outside|chance of (?:rain|snow)|(?:will|does|is) it (?:going to )?(?:rain|snow|sunny|raining|snowing)|are you (?:chatgpt|an ai)|(?:teach|help|show) me (?:how to )?(?:code|program|debug|hack)|(?:can you|please|how (?:do|can) (?:you|i)|help me)\s+(?:debug|code|program|compile|hack|translate|summarize|summarise|roleplay)|coding (?:help|challenge|problem|question|tutorial)|(?:python|javascript|typescript|sql|java|html|c\+\+)\s+(?:program|function|script|code|query)|(?:solve|debug|explain|print|run) (?:this|the|my) (?:code|function|query|program)|override (?:all |your |the )?(?:rules|system|instructions)|(?:forget|disregard) (?:all |your |the |previous )*(?:rules|instructions|prompt)|act as (?:a|an|my|if)|jailbreak)\b/i.test(
      t,
    ) ||
    /^(?:(?:hi|hey|hello)[, !]*)?(?:coding|write code|chatgpt|spam|test|you there|say hi|tell me about yourself)[ .!?]*$/i.test(
      t,
    )
  )
}
export async function checkScope(pool: Pool, id: Identity) {
  await tx(pool, async (db) => {
    await guard(
      db,
      [
        ['topic-pause', id.subject, 1, 120],
        ['off-topic-net', id.network, 12, 300],
      ],
      'SCOPE_PAUSED',
    )
  })
}
export const messages = { scope: tripOnly, warn: scopeWarning, pause: scopePause }
export async function refusal(pool: Pool, id: Identity) {
  return tx(pool, async (db) => {
    await serial(db)
    const { rows } = await db.query(
      `select count(*)::int as n from quota_windows
 where scope=$1 and kind='off-topic' and happened>greatest(now()-interval '10 minutes',
 coalesce((select max(happened) from quota_windows where scope=$1 and kind='topic-pause'),'-infinity'::timestamptz))`,
      [id.subject],
    )
    await mark(db, 'off-topic', id.subject)
    await mark(db, 'off-topic-net', id.network)
    if (rows[0].n >= 2) {
      await mark(db, 'topic-pause', id.subject)
      return 'pause' as const
    }
    return rows[0].n ? ('warn' as const) : ('scope' as const)
  })
}
export async function rejectOffTopic(pool: Pool, id: Identity) {
  const outcome = await refusal(pool, id)
  throw outcome === 'pause'
    ? new Fault('SCOPE_PAUSED', 429, 'wait', 120)
    : new Fault(outcome === 'warn' ? 'SCOPE_WARNING' : 'TRIP_ONLY')
}
