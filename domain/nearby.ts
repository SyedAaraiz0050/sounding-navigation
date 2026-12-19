import type { Stop } from './trip'

// A search phrase is not a place. Only a signed provider result can be routed.
export const nearbyPattern =
  /\b(?:nearest|closest|nearing|near[ -]?by|close by|near (?:me|here)|around (?:me|here)|close to (?:me|here))\b/i
export const closest = /\b(?:nearest|closest|nearing)\b/i
export const isNearbyEnd = (s: Stop) =>
  s.slot === 'end' && s.kind === 'venue' && nearbyPattern.test(s.query)
export function searchPhrase(q: string) {
  const term = q
    .replace(new RegExp(nearbyPattern.source, 'gi'), ' ')
    .replace(/^(?:a|an|the|please)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return term || q
}
