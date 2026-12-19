import type { Place } from './trip'

// Only compare the street line. Extra location detail in a provider label
// must not masquerade as a spelling change.
const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[.’']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
const suffixes: Record<string, string> = {
  st: 'street',
  str: 'street',
  rd: 'road',
  ave: 'avenue',
  av: 'avenue',
  dr: 'drive',
  cres: 'crescent',
  cr: 'crescent',
  ct: 'court',
  crt: 'court',
  ln: 'lane',
  pl: 'place',
  hwy: 'highway',
  blvd: 'boulevard',
  sq: 'square',
  terr: 'terrace',
  cir: 'circle',
  hts: 'heights',
  ext: 'extension',
  cl: 'close',
}
const official = new Set([
  ...Object.values(suffixes),
  'hill',
  'cove',
  'line',
  'path',
  'loop',
  'way',
  'turn',
  'row',
])
const compass: Record<string, string> = {
  n: 'north',
  s: 'south',
  e: 'east',
  w: 'west',
  north: 'north',
  south: 'south',
  east: 'east',
  west: 'west',
}

// A transposition is one slip. Never fuzzy-match the civic number, direction,
// municipality or house-number suffix.
export function streetDistance(a: string, b: string) {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > 2 || Math.max(a.length, b.length) > 80) return Infinity
  let older: number[] = [],
    prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + Number(a[i - 1] !== b[j - 1]))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j]!, older[j - 2]! + 1)
    }
    older = prev
    prev = row
  }
  return prev[b.length]!
}

const city = /\b(?:st|saint) johns\b/
export function streetLine(raw: string) {
  const [first = '', ...rest] = fold(raw).split(/\s*,\s*/)
  const line = first.replace(/ (?:st|saint) johns(?: nl)?$/, '')
  const number = line.match(/^#?(\d+[a-z]?(?:-\d+[a-z]?)?)\s+/)?.[1] ?? ''
  const words = line.replace(/^#?\d+[a-z]?(?:-\d+[a-z]?)?\s+/, '').split(' ')
  const last = words.at(-1)!
  const direction = words.length > 2 && Object.hasOwn(compass, last) ? compass[words.pop()!]! : ''
  const tail = words.at(-1)!
  const type =
    words.length > 1
      ? Object.hasOwn(suffixes, tail)
        ? suffixes[tail]!
        : official.has(tail)
          ? tail
          : ''
      : ''
  if (type) words.pop()
  const name = words
    .join(' ')
    .replace(/^saint /, 'st ')
    .replace(/[- ]/g, '')
  // Corrections from the local directory are limited to the city proper.
  const local =
    line !== first ||
    !rest.length ||
    city.test(rest[0]!) ||
    /^(?:nl|newfoundland(?: and labrador)?|canada|ca)$/.test(rest[0]!)
  return {
    number,
    name,
    type,
    direction,
    local,
    municipality: !local ? rest[0] : undefined,
    city: city.test(rest[0] ?? '') || line !== first,
  }
}
type Parts = ReturnType<typeof streetLine>

export function streetScore(a: Parts, b: Parts) {
  if (!a.name || !b.name || a.direction !== b.direction || (a.type && a.type !== b.type)) return Infinity
  const d = streetDistance(a.name, b.name)
  const size = Math.min(a.name.length, b.name.length)
  return d <= (size >= 8 ? 2 : size >= 4 ? 1 : 0) ? d : Infinity
}

export function addressMatch(query: string, p: Pick<Place, 'name' | 'address'>) {
  const requested = streetLine(query),
    actual = streetLine(p.address || p.name)
  if (requested.number && requested.number !== actual.number) return 'reject'
  if (
    (requested.municipality && requested.municipality !== actual.municipality) ||
    (requested.city && actual.municipality)
  )
    return 'reject'
  const score = streetScore(requested, actual)
  return score === 0 ? 'match' : Number.isFinite(score) ? 'suggest' : 'reject'
}

export function isAddressCorrection(query: string, p: Pick<Place, 'name' | 'address'>) {
  return addressMatch(query, p) === 'suggest'
}
