// Narrow St. John's search hints, never coordinates or routable destinations.
// The original request stays visible and a provider choice is always required.
// See docs/local-search.md for review dates and official references.
type Hint = { term: string; match: RegExp; source: string }
export function localHint(query: string): Hint | undefined {
  const name = query
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '')
  if (
    /^(?:(?:mun|memorial(?: university(?: of newfoundland)?)?)(?:'s|’s)? (?:main |central )?library|qe(?:\s*ii|2)(?: library)?|queen elizabeth (?:ii|2) library)$/.test(
      name,
    )
  ) {
    return {
      term: 'Queen Elizabeth II Library, Memorial University',
      match: /\b(?:queen elizabeth (?:ii|2)|qe\s*(?:ii|2))\b/i,
      source: 'https://www.library.mun.ca/qeii/',
    }
  }
  if (
    /^(?:mun (?:university )?cent(?:re|er)|memorial university cent(?:re|er)|(?:mun )?smallwood (?:university )?cent(?:re|er))$/.test(
      name,
    )
  ) {
    return {
      term: 'MUN University Centre',
      match: /\b(?:university|smallwood) cent(?:re|er)\b/i,
      source: 'https://www.mun.ca/university-calendar/st-johns-campus/',
    }
  }
  if (
    name === 'mun' ||
    name === 'memorial university' ||
    name === 'memorial university of newfoundland'
  ) {
    return {
      term: 'Memorial University of Newfoundland',
      match: /^memorial university(?: of newfoundland)?(?:[ ,–-]+st\.? john[’']s(?: campus)?)?$/i,
      source: 'https://www.mun.ca/university-calendar/st-johns-campus/',
    }
  }
  return undefined
}
export function routePoint(
  legs: { line: { lat: number; lng: number }[] }[] | undefined,
  offset: number,
) {
  if (!legs || offset < 0 || offset > legs.length) return
  return offset === 0 ? legs[0]?.line[0] : legs[offset - 1]?.line.at(-1)
}
