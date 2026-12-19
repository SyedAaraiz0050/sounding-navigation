import { type Plan, type Stop } from '../domain/trip'
import { requireThat } from './fault'
import { visitEvidence } from './visit-evidence'

// A model can return a well-formed but wrong association. These guardrails
// cover high-impact patterns we can verify independently. Fall back to a
// question when two plausible targets remain.
const kinds = {
  coffee: /\b(?:coffee(?: shop)?|caf[eé]|espresso|latte)(?=[^\p{L}]|$)/iu,
  fuel: /\b(?:fuel|gas(?: station)?|petrol|gasoline)\b/i,
  pharmacy: /\b(?:pharmacy|drug ?store|chemist)\b/i,
}
type Category = keyof typeof kinds
const categories = Object.keys(kinds) as Category[]
const matches = (s: Stop, k: Category) => s.kind === k || kinds[k].test(s.query)
const normalize = (v: string) => v.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim()

function targetFor(raw: string, stops: Stop[], linked: ReturnType<typeof visitEvidence>) {
  const phrase = normalize(raw)
  if (/^(?:my |the )?(?:destination|final stop|end)\b/.test(phrase)) return [stops.at(-1)!]
  const kind = categories.find((k) => kinds[k].test(phrase))
  const named = stops.filter((s) => {
    const name = normalize(s.query).replace(/^(?:a |the )/, '')
    return (s.kind === 'venue' || s.kind === 'address') && name.length > 1 && phrase.includes(name)
  })
  if (named.length || !kind) return named
  return stops.filter((s) => matches(s, kind) || linked.get(s) === kind)
}
function requirements(text: string, stops: Stop[], linked: ReturnType<typeof visitEvidence>) {
  for (const fragment of text.split(/[.!?;]\s+|\s+but\s+/i)) {
    const words = normalize(fragment)
    const parking = words.match(
      /(?:wheelchair[- ]?)?accessible (?:parking|space|spot)|blue zone(?: parking)?/,
    )
    if (parking) {
      const question = /\b(?:is there|does|do they|are there|can i|which|where is)\b/.test(words)
      const soft = /\b(?:prefer|ideally|optional|if possible|nice to have)\b/.test(words)
      const before = words.slice(0, parking.index).trim()
      const after = words.slice(parking.index! + parking[0].length).trim()
      const clause = after
        .match(/^(?:at|for|near|by|outside)\s+(.+)/)?.[1]
        ?.split(/[,;]|\s+(?:then|and|before)\s+/)[0]
      const relation = before
        .match(/([^,;]*?)(?:\s+with|\s+needs?|\s+that has|\s+must have|\s+requires?)\s*$/)?.[1]
        ?.split(/\b(?:then|and|before|after|to)\b/)
        .at(-1)
      const target = clause ?? relation
      if (target && !question) {
        const options = targetFor(target, stops, linked)
        requireThat(
          options.length === 1 && options[0]!.parking === (soft ? 'preferred' : 'required'),
          'WRONG_TARGET',
        )
      }
      if (!question && !soft)
        requireThat(
          stops.some((s) => s.parking === 'required'),
          'MISSING_REQUIREMENT',
        )
      if (question && !/\b(?:must|require|need)\b/.test(words) && text === fragment)
        requireThat(!stops.some((s) => s.parking === 'required'), 'WRONG_TARGET')
    }
    if (/\bquiet\b/.test(words)) {
      const hard =
        /\b(?:must|required?|mandatory|has to be)\b[^,;.]{0,25}\bquiet\b|\bquiet\b[^,;.]{0,14}\b(?:required|mandatory)\b/.test(
          words,
        )
      const intent = hard ? 'required' : 'preferred'
      const scoped = words.match(
        /quiet\s+(coffee(?: shop)?|caf[eé]|pharmacy|drug ?store|gas station)/,
      )?.[1]
      const options = scoped ? targetFor(scoped, stops, linked) : stops
      requireThat(options.filter((s) => s.quiet === intent).length === 1, 'WRONG_TARGET')
    }
  }
}

export function verifyContext(text: string, p: Plan, prior?: Plan) {
  const stops = p.stops.slice(1)
  const linked = visitEvidence(text, stops)
  requirements(text, stops, linked)
  if (prior) {
    const additions = stops.filter((s) => !prior.stops.some((a) => a.slot === s.slot))
    for (const relation of ['before', 'after'] as const) {
      const anchor = text.match(
        new RegExp(
          '\\b' +
            relation +
            ' (?:the |a |my )?(gas(?: station)?|fuel|coffee(?: shop)?|pharmacy|drug ?store|petrol)',
          'i',
        ),
      )?.[1]
      if (!anchor) continue
      const options = targetFor(
        anchor,
        stops.filter((s) => s.slot !== 'end' && prior.stops.some((v) => v.slot === s.slot)),
        linked,
      )
      requireThat(options.length === 1 && additions.length > 0, 'STOP_ORDER')
      const k = stops.findIndex((s) => s.slot === options[0]!.slot),
        n = stops.indexOf(additions[0]!)
      requireThat(relation === 'after' ? n === k + 1 : n < k, 'STOP_ORDER')
    }
    return
  }
  const via = stops.slice(0, -1)
  if (!via.length || !/\b(?:then|afterwards|in that order|followed by)\b/i.test(text)) return
  const words = normalize(text)
  const positions = via.map((s) => {
    // Prefer the actual span. Two named cafés are distinct visits even though
    // both are coffee stops. A repeated phrase has no unique text position.
    const name = normalize(s.query)
    const at = words.indexOf(name)
    if (at >= 0) return words.lastIndexOf(name) === at ? at : -1
    const kind = categories.find((k) => matches(s, k))
    return kind ? words.search(kinds[kind]) : -1
  })
  if (positions.every((n) => n >= 0) && new Set(positions).size === positions.length)
    requireThat(
      positions.every((v, i) => i === 0 || v > positions[i - 1]!),
      'STOP_ORDER',
    )
  const end = stops.at(-1)!
  if (end.kind === 'return') return
  const name = normalize(end.query),
    at = words.indexOf(name)
  if (at < 0 || words.lastIndexOf(name) !== at) return
  for (const v of positions) {
    if (v <= at) continue
    const sequence = words.slice(at + name.length, v)
    // “Go to X after A, then B” and “Go to X. First A then B” name the
    // destination early. Only use explicit forward ordering as evidence.
    const forward = /\b(?:then|afterwards|followed by)\b/.test(sequence)
    const deferred =
      /\b(?:after|first|before|on (?:the|my) way|via|stop(?:ping)? (?:at|for)|with)\b/.test(sequence)
    requireThat(!forward || deferred, 'STOP_ORDER')
  }
}
