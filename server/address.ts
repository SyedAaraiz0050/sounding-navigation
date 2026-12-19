import { addressMatch, streetLine, streetScore } from '../domain/address'
import { inRegion, type Place } from '../domain/trip'
import streets from '../knowledge/streets.json' with { type: 'json' }
import { Fault } from './fault'

// Statistics Canada, National Road Network, NL 7.0. Street names only.
// Contains information licensed under the Open Government Licence – Canada.
// https://open.canada.ca/en/open-government-licence-canada/ • docs/street-names.md
const names = streets.map((name) => ({ name, parts: streetLine(name) }))

// A spelling hint is a search term only. No point or civic address is inferred
// from this directory. A tie, unknown locality or exact spelling costs no retry.
export function alternativeStreet(query: string) {
  const original = streetLine(query)
  if (!original.local || original.name.length < 4 || !original.type) return
  let best = Infinity,
    choice: string | undefined
  for (const { name, parts } of names) {
    const distance = streetScore(original, parts)
    if (distance === 0) return
    if (!Number.isFinite(distance)) continue
    if (distance < best) {
      best = distance
      choice = name
    } else if (distance === best) choice = undefined
  }
  const civic = query.trim().match(/^#?\d+[a-z]?(?:-\d+[a-z]?)?\s+/i)?.[0] ?? ''
  return choice ? civic + choice + ", St. John's" : undefined
}

type Lookup = (query: string) => Promise<Place[]>
async function lookup(query: string, geocode: Lookup) {
  try {
    const rows = await geocode(query)
    return rows.filter((p, i) => inRegion(p.point) && rows.findIndex((v) => v.id === p.id) === i)
  } catch (error) {
    if (error instanceof Fault && error.code === 'PLACE_UNAVAILABLE') return []
    throw error
  }
}

export async function resolveAddress(query: string, geocode: Lookup): Promise<Place[]> {
  // Always use the supplied quota-guarded function, including the second search.
  // No retry on a timeout, denied authorization, upstream fault or exhausted quota.
  const rows = await lookup(query, geocode)
  const matches = rows.filter((p) => addressMatch(query, p) === 'match')
  if (matches.length) return matches.slice(0, 3)
  const suggestions = rows.filter((p) => addressMatch(query, p) === 'suggest')
  if (suggestions.length) return suggestions.slice(0, 3)
  const alternate = alternativeStreet(query)
  if (!alternate) return []
  const verified = await lookup(alternate, geocode)
  return verified
    .filter((p) => addressMatch(alternate, p) === 'match' && addressMatch(query, p) === 'suggest')
    .slice(0, 3)
}
