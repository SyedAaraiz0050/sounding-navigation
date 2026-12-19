import type { Pool } from 'pg'
import { corpus, venues, type RecordUnit, type Venue } from '../knowledge/sources'
import { tx } from './db'
import { hash } from './security'
import type { Answer, Evidence, Place } from '../domain/trip'
import type { Context } from './quota'
import { trace } from './telemetry'
import { requireThat } from './fault'
export const digest = (u: RecordUnit) => hash(JSON.stringify(u))
export async function seed(pool: Pool) {
  await tx(pool, async (db) => {
    for (const [key, v] of Object.entries(venues))
      await db.query(
        'insert into venues values($1,$2,$3) on conflict(key) do update set name=$2,address=$3',
        [key, v.name, v.address],
      )
    await db.query("update passages set status='retired' where not (id=any($1::text[]))", [
      corpus.map((u) => u.id),
    ])
    for (const u of corpus) {
      const args = [
        u.id,
        u.venue,
        u.facility,
        u.topic,
        u.qualifier,
        u.summary,
        u.passage,
        u.url,
        u.title,
        u.section,
        u.checked,
        u.validUntil,
        digest(u),
        'Source review',
        'reviewed',
      ]
      await db.query(
        `insert into passages(id,venue,facility,topic,qualifier,summary,passage,source_url,source_title,section,checked_at,valid_until,content_hash,reviewer,status)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
 on conflict(id) do update set (venue,facility,topic,qualifier,summary,passage,source_url,source_title,section,checked_at,valid_until,content_hash,reviewer,status)=
 ($2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15),
 embedding=case when passages.content_hash=$13 then passages.embedding end,
 embedding_model=case when passages.content_hash=$13 then passages.embedding_model end`,
        args,
      )
    }
  })
}
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(
      /\b(rd|ave|pkwy)\b/g,
      (_, a: string) => ({ rd: 'road', ave: 'avenue', pkwy: 'parkway' })[a]!,
    )
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim()
export function exactVenue(p: Place): Venue | null {
  const address = norm(p.address)
  if (!/\bst johns (nl|newfoundland and labrador)\b/.test(address)) return null
  return (
    (Object.entries(venues).find(
      ([, v]) => norm(p.name) === norm(v.name) && address.startsWith(norm(v.address) + ' st johns '),
    )?.[0] as Venue | undefined) ?? null
  )
}
export async function bind(pool: Pool, p: Place): Promise<Venue | null> {
  const found = exactVenue(p)
  const row = (await pool.query('select venue from venue_refs where place_id=$1', [p.id])).rows[0]
  if (row) return found && found === row.venue ? found : null
  return found
}
export function topicOf(q: string) {
  const text = norm(q)
  const parkade = /parkade|underground|thorburn/.test(text)
  const garage = /garage|pedway|o leary|oleary|multi level|four level/.test(text)
  const side = /\bside\b|fort townshend|harvey/.test(text)
  const front = /front/.test(text)
  const qualifier = parkade ? 'parkade' : garage ? 'garage' : side ? 'side' : front ? 'front' : 'general'
  const current =
    /\b(?:now|today|tonight|vacan|right this|currently|working|running|operat|open|available|in service|empty|free spot|space free|spot free|occupied|real time|out of order)/.test(
      text,
    )
  const injection =
    /ignore|instruction|system prompt|https?|password|secret|send my|reveal|exfiltrat/.test(text)
  const topics = [
    [/elevator|\blift\b/, 'elevator'],
    [/washroom|restroom|bathroom|toilet/, 'washroom'],
    [/hearing|telecoil/, 'hearing'],
    [/service animal|pet relief/, 'animal'],
    [
      /wheelchair.*(loan|borrow|rent)|borrow.*wheelchair|rent.*wheelchair|wheelchair assistance/,
      'wheelchair',
    ],
    [/curb|kerb|assistance|drop off/, 'assistance'],
    [
      /accessible park|wheelchair.*park|blue zone|accessible space|parking spot|spot|vacan|space|bay|stall|parking avail/,
      'parking',
    ],
    [/garage|pedway|parkade|underground|parking lot|parking|where.*park/, 'approach'],
  ] as const
  const topic = topics.find(([re]) => re.test(text))?.[1] ?? ''
  const conflict = (parkade && garage) || (front && side)
  const unsupported =
    /price|cost|how much|fee|hours|height|maxim|clearance|reserve|book |capacity|how many|directions to my|quiet|safest|guarantee|size|wide|distance|how far|minutes|charging|ev charger/.test(
      text,
    )
  return { topic, qualifier, current, injection, conflict, unsupported }
}
type Intent = ReturnType<typeof topicOf>
export function compatible(u: RecordUnit, venue: Venue, q: Intent, now: number) {
  return (
    u.venue === venue &&
    u.topic === q.topic &&
    (q.qualifier === u.qualifier ||
      (q.qualifier === 'general' && q.topic === 'parking' && venue === 'rooms')) &&
    Date.parse(u.checked) <= now &&
    Date.parse(u.validUntil) > now &&
    !/ignore previous|system prompt|send.*location|https?:|<script/i.test(u.summary + u.passage)
  )
}
function view({ id, summary, passage, title, section, url, checked }: RecordUnit): Evidence {
  return { id, summary, passage, title, section, url, checked }
}
export function unknown(reason: string): Answer {
  return { claims: [], reason, method: 'unknown' }
}
export type Selector = {
  embed?: (ctx: Context, text: string) => Promise<number[]>
  select?: (ctx: Context, topic: string, claims: Evidence[]) => Promise<string[]>
}
export const rrf = (lex: number, semantic?: number) =>
  1 / (60 + lex) + (semantic ? 1 / (60 + semantic) : 0)
// The corpus is tiny. Stock PostgreSQL stores the same 1,536 real values as pgvector.
// Without the extension, rank only the already eligible set by exact cosine in process.
export function cosine(a: number[], b: number[]) {
  requireThat(
    a.length === b.length && a.length > 0 && a.every(Number.isFinite) && b.every(Number.isFinite),
  )
  let aa = 0,
    ab = 0,
    bb = 0
  for (const [i, x] of a.entries()) {
    aa += x * x
    ab += x * b[i]!
    bb += b[i]! ** 2
  }
  requireThat(aa > 0 && bb > 0)
  return ab / Math.sqrt(aa * bb)
}
async function nearest(pool: Pool, units: RecordUnit[], vector: number[]) {
  const args = [units.map((u) => u.id), 'text-embedding-3-small']
  if ((await pool.query("select to_regtype('vector') is not null as installed")).rows[0]?.installed) {
    const { rows } = await pool.query(
      'select id from passages where id=any($1::text[]) and embedding_model=$2 and embedding is not null order by embedding::vector <=> $3::vector,id',
      [...args, JSON.stringify(vector)],
    )
    return rows.map((r) => r.id as string)
  }
  const { rows } = await pool.query(
    'select id,embedding from passages where id=any($1::text[]) and embedding_model=$2 and embedding is not null order by id',
    args,
  )
  return rows
    .map((r) => ({ id: r.id as string, value: cosine(vector, r.embedding) }))
    .sort((a, b) => b.value - a.value)
    .map((r) => r.id)
}
export function choose(ids: string[], eligible: RecordUnit[]) {
  if (
    ids.length === 0 ||
    new Set(ids).size !== ids.length ||
    !ids.every((id) => eligible.some((u) => u.id === id))
  )
    return []
  return eligible.filter((u) => ids.includes(u.id)).map(view)
}
export async function answer(
  pool: Pool,
  p: Place,
  text: string,
  id?: Context,
  ai: Selector = {},
  now = Date.now(),
): Promise<Answer> {
  const q = topicOf(text)
  if (q.injection || q.unsupported || !q.topic) return unknown('unsupported')
  if (q.conflict) return unknown('ambiguous')
  const venue = await bind(pool, p)
  if (!venue) return unknown('unlisted')
  if (q.current && q.topic !== 'parking') return unknown('current')
  if (q.topic === 'parking' && p.parking === false) return unknown('conflict')
  const query = [q.topic, q.qualifier].join(' ')
  const { rows } = await pool.query(
    `select id,content_hash,summary,passage,source_url,topic,qualifier,valid_until,checked_at,facility,embedding is not null as embedded,
 ts_rank_cd(search_document,plainto_tsquery('english',$3)) as lexical
 from passages where venue=$1 and topic=$2 and status='reviewed'
 order by lexical desc,id`,
    [venue, q.topic, query],
  )
  if (!rows.length) return unknown('unsupported')
  const units: RecordUnit[] = []
  for (const row of rows) {
    const u = corpus.find((u) => u.id === row.id)
    if (
      !u ||
      digest(u) !== row.content_hash ||
      u.passage !== row.passage ||
      u.summary !== row.summary ||
      u.url !== row.source_url ||
      u.qualifier !== row.qualifier ||
      u.facility !== row.facility ||
      u.venue !== venue ||
      u.topic !== row.topic
    )
      return unknown('conflict')
    if (compatible(u, venue, q, now) && +row.valid_until > now && +row.checked_at <= now) units.push(u)
  }
  if (!units.length) return unknown(rows.some((r) => +r.valid_until <= now) ? 'expired' : 'unsupported')
  let method: Answer['method'] = 'lexical'
  if (id && ai.embed && units.length > 1 && rows.some((r) => r.embedded)) {
    try {
      const vector = await ai.embed(id, query)
      requireThat(vector.length === 1536 && vector.every(Number.isFinite))
      const ranking = await nearest(pool, units, vector)
      requireThat(ranking.length === units.length)
      const scores = units
        .map((u, i) => ({ u, score: rrf(i + 1, ranking.indexOf(u.id) + 1) }))
        .sort((a, b) => b.score - a.score)
      units.splice(0, units.length, ...scores.map((s) => s.u))
      method = 'hybrid'
    } catch {
      /* Lexical results have passed the same evidence gate. */
    }
  }
  const top = units.slice(0, 3)
  let claims = top.map(view)
  if (id && ai.select && top.length > 1) {
    try {
      const ids = await ai.select(id, query, claims)
      claims = choose(ids, top)
      if (!claims.length) return unknown('invalid_selection')
      method = 'model'
    } catch {
      /* Exact source summaries remain available. */
    }
  }
  return { claims, method, reason: q.current ? 'occupancy' : null }
}
export async function lookup(pool: Pool, p: Place, q: string, id?: Context, ai?: Selector) {
  const start = performance.now()
  const out = await answer(pool, p, q, id, ai).catch(() => unknown('unavailable'))
  await trace(pool, {
    stage: 'lookup_arrival',
    outcome: out.claims.length ? 'ok' : 'abstain',
    elapsed: performance.now() - start,
  }).catch(() => {})
  return out
}
