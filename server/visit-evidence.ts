import type { Stop } from '../domain/trip'
import { requireThat } from './fault'

// The activity is often outside the copied place span, e.g. “coffee at East
// Bakery”. Preserve the literal venue for lookup. A category on its own must
// never license dropping the name or substituting some other matching visit.
type Activity = 'coffee' | 'fuel' | 'pharmacy'
const normalize = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()
const stripArticle = (s: string) => s.replace(/^(?:a|an|the)\s+/, '')
const activities =
  /\b(coffees?|latte|espresso|café|cafe|fuel|gas(?:oline)?|petrol|fill up|prescriptions?|medications?)\s+(?:at|from|inside)\s+/giu
const pickup =
  /\bpick(?:ing|ed)?\s+(?:(?!(?:then|afterwards?|before|finally)\b)[\p{L}'-]+\s+){1,7}?(?:at|from|form|outside)\s+/giu
const passenger =
  /\bpick(?:ing|ed)?\s+(?:up\s+)?(?:(?:my|our|a|the)\s+)?(?:friends?|colleagues?|passengers?|roommates?|kids?|siblings?|parents?|partner|me|us|him|her|them)\b/
const temporal = /^(?:\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?\b|$)|noon\b|midnight\b)/

function matchingPlace(after: string, stops: Stop[]) {
  const target = stripArticle(after)
  const street = target.match(
    /^\d+[a-z]?\s+(?:[\p{L}'-]+\s+){1,6}?(?:st(?:reet)?|r(?:oa)?d|ave(?:nue)?|lane|ln|drive|dr|way|boulevard|blvd|court|ct|place|pl|crescent|cres|terrace)\b/iu,
  )?.[0]
  return stops.find((s) => {
    const q = stripArticle(normalize(s.query))
    return (
      q.length >= 2 &&
      target.startsWith(q) &&
      (!street || q.startsWith(street)) &&
      !/^[\p{L}\d]/u.test(target.slice(q.length))
    )
  })
}

export function visitEvidence(text: string, stops: Stop[]) {
  const words = normalize(text)
  const linked = new Map<Stop, Activity>()
  if (passenger.test(words)) requireThat(words.search(pickup) >= 0, 'MISSING_STOP')
  for (const pattern of [pickup, activities]) {
    for (const hit of words.matchAll(pattern)) {
      const after = words.slice(hit.index! + hit[0].length)
      if (temporal.test(after) || /^(?:here|my starting point|our starting point)\b/.test(after))
        continue
      const place = matchingPlace(after, stops)
      requireThat(place, 'MISSING_STOP')
      // A stated pickup followed by another destination is a visit, never
      // the trip origin and never the endpoint of that forward sequence.
      if (
        /\b(?:and|then|afterwards|followed by)\s+(?:go|take|head|drive|bring|drop|visit|stop|continue|return)\b/.test(
          after,
        )
      )
        requireThat(place.slot !== 'end', 'STOP_ORDER')
      if (pattern === pickup) continue
      const activity: Activity = /^(?:gas|fuel|petrol|fill up)/.test(hit[1]!)
        ? 'fuel'
        : /^(?:prescription|medication)/.test(hit[1]!)
          ? 'pharmacy'
          : 'coffee'
      linked.set(place, activity)
    }
  }
  for (const s of stops) {
    if (s.kind !== 'venue' && s.kind !== 'address') continue
    const name = normalize(s.query)
    const at = words.indexOf(name)
    if (at < 0 || words.lastIndexOf(name) !== at) continue
    const suffix = words.slice(at + name.length)
    if (/^\s+for\s+(?:a\s+)?(?:coffee|espresso|latte)\b/.test(suffix)) linked.set(s, 'coffee')
  }
  return linked
}
