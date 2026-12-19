import { expect, it } from 'vitest'
import { inputStop, intermediate, type Stop } from '../domain/trip'
import { promptHash, validateProposal, type Proposal } from '../server/contract'
import { verifyContext } from '../server/context-checks'

// These are model-shaped fixtures. The addresses never leave this test.
type Visit = [string, Proposal['stops'][number]['kind'], number?]
function proposal(destination: string, visits: Visit[] = [], nearby = false): Proposal {
  const request: Proposal['request'] = ['geocode_place', 'compute_route']
  if (visits.length) request.push('estimate_stop_duration')
  if (nearby) request.push('search_nearby_places')
  return {
    intent: 'plan',
    destination,
    request,
    clarify: null,
    deadline: null,
    requirements: [],
    stops: visits.map(([phrase, kind, minutes], i) => ({
      phrase,
      kind,
      minutes: minutes ?? null,
      slot: intermediate[i]!,
      after: intermediate[i - 1] ?? 'start',
    })),
  }
}
function read(
  text: string,
  raw: Proposal,
  origin: Stop = inputStop('start', 'Current location', 'gps'),
) {
  const p = validateProposal(
    raw,
    { text, hasOrigin: true },
    origin,
    Date.parse('2026-12-18T16:00:00Z'),
  ).plan!
  verifyContext(text, p)
  return p.stops
}
const pickup: Visit = ['45 Sample Road', 'address'],
  bakery: Visit = ['Rocket Bakery', 'venue']
it('does not change the frozen planner instructions or strict schema', () => {
  expect(promptHash).toBe('5798134e06dd64d1cc4ff570b5852a281be7e7f13be87fa64bc71d9781f3db73')
})
it.each([
  'Pick my friend from',
  'Pick up Sam at',
  'I need to pick my friend up at',
  'Please pick up a friend form',
])('keeps the pickup before an acronym destination · %s', (intro) => {
  const text = intro + ' 45 Sample Road\nand then go to MUN. Plan the trip.'
  const stops = read(text, proposal('MUN', [pickup]))
  expect(stops.map((s) => s.query)).toEqual(['Current location', '45 Sample Road', 'MUN'])
  expect(stops[1]!.kind).toBe('address')
  expect(() => read(text, proposal('MUN'))).toThrow('MISSING_STOP')
  expect(() => read(text, proposal('MUN', [['Sample Road', 'address']]))).toThrow('MISSING_STOP')
  expect(() => read(text, proposal('MUN', [['45', 'address']]))).toThrow('MISSING_STOP')
  expect(() => read(text, proposal('45 Sample Road', [['MUN', 'venue']]))).toThrow('STOP_ORDER')
})
it('asks where to pick up a passenger rather than accepting only the destination', () => {
  const text = 'Pick my friend up and take us to MUN'
  expect(() => read(text, proposal('MUN'))).toThrow('MISSING_STOP')
  const clarify: Proposal = {
    ...proposal('MUN'),
    intent: 'clarify',
    destination: null,
    request: [],
    clarify: 'address',
  }
  expect(
    validateProposal(clarify, { text, hasOrigin: true }, inputStop('start', 'Origin'), 0),
  ).toMatchObject({ plan: null, actions: [], clarify: 'address' })
})
it('anchors the activity to the named café and preserves an explicit dwell time', () => {
  const text = 'Pick up Sam at 45 Sample Road, grab coffee at Rocket Bakery and then go to MUN.'
  const visits = read(text, proposal('MUN', [pickup, bakery]))
  expect(visits.map((s) => [s.query, s.minutes])).toEqual([
    ['Current location', 0],
    ['45 Sample Road', 0],
    ['Rocket Bakery', 10],
    ['MUN', 0],
  ])
  expect(() => read(text, proposal('MUN', [bakery, pickup]))).toThrow('STOP_ORDER')
  expect(() => read(text, proposal('MUN', [pickup, ['coffee', 'coffee']], true))).toThrow('MISSING_STOP')
  const changed = read(
    'Have coffee at Rocket Bakery for 18 minutes, then go to MUN.',
    proposal('MUN', [['Rocket Bakery', 'venue', 18]]),
  )
  expect(changed[1]).toMatchObject({ minutes: 18, kind: 'venue', query: 'Rocket Bakery' })
})
it('handles a named activity on the route or as the final destination', () => {
  expect(
    read('I wanna drink coffee at Rocket Bakery then head to the mall.', proposal('mall', [bakery]))[1],
  ).toMatchObject({ query: 'Rocket Bakery', kind: 'venue', minutes: 10 })
  expect(read('Take me for coffee at Rocket Bakery.', proposal('Rocket Bakery')).at(-1)).toMatchObject({
    query: 'Rocket Bakery',
    kind: 'venue',
    minutes: 0,
  })
  expect(
    read(
      'Fill up at Cedar Garage then collect a prescription from River Dispensary then go to MUN.',
      proposal('MUN', [
        ['Cedar Garage', 'venue'],
        ['River Dispensary', 'venue'],
      ]),
    ).map((s) => s.minutes),
  ).toEqual([0, 5, 10, 0])
})
it('preserves grounded names tagged by activity and rejects unsupported reclassification', () => {
  const v = proposal('MUN', [['Rocket Bakery', 'coffee']], true)
  expect(read('Drink coffee at Rocket Bakery and then go to MUN.', v)[1]).toMatchObject({
    kind: 'venue',
    query: 'Rocket Bakery',
    minutes: 10,
  })
  expect(() => read('Visit Rocket Bakery then get coffee on the way to MUN.', v)).toThrow(
    'CATEGORY_MISMATCH',
  )
  expect(
    read('Stop at Rocket Bakery for a coffee, then drive to MUN.', proposal('MUN', [bakery]))[1]!
      .minutes,
  ).toBe(10)
})
it('keeps quiet and parking constraints on the named coffee venue', () => {
  const text = 'I want a quiet coffee at Rocket Bakery with accessible parking then go to MUN.'
  const v = proposal('MUN', [bakery])
  v.request.push('lookup_arrival')
  v.requirements = [
    { target: 's1', property: 'quiet', phrase: 'quiet', strength: 'preferred' },
    { target: 's1', property: 'parking', phrase: 'accessible parking', strength: 'required' },
  ]
  expect(read(text, v)[1]).toMatchObject({
    parking: 'required',
    quiet: 'preferred',
    query: 'Rocket Bakery',
  })
  v.requirements[1]!.target = 'end'
  expect(() => read(text, v)).toThrow('WRONG_TARGET')
})
it('matches activities locally without borrowing a different place or the origin', () => {
  expect(() => read('I need coffee then go to Rocket Bakery.', proposal('Rocket Bakery'))).toThrow(
    'MISSING_STOP',
  )
  expect(() =>
    read('Stop for coffee then go to MUN.', proposal('MUN'), inputStop('start', 'Coffee House')),
  ).toThrow('MISSING_STOP')
  expect(() =>
    read(
      'Get coffee at Rocket Bakery then visit the nearest Tims, then go to MUN.',
      proposal('MUN', [['nearest Tims', 'coffee']], true),
    ),
  ).toThrow('MISSING_STOP')
  const text = 'Get coffee at Rocket Bakery then visit the nearest Tims, then go to MUN.'
  const visits = read(text, proposal('MUN', [bakery, ['nearest Tims', 'coffee']], true))
  expect(visits.slice(1, -1).map((s) => s.query)).toEqual(['Rocket Bakery', 'nearest Tims'])
  expect(() => read(text, proposal('MUN', [['nearest Tims', 'coffee'], bakery], true))).toThrow(
    'STOP_ORDER',
  )
})
it('accepts either lookup tool for a literal nearby endpoint, preserving mandatory address lookup', () => {
  const text = 'Go to the closest coffee shop after picking up a friend from 80 Sample Road.'
  const raw = proposal('closest coffee shop', [['80 Sample Road', 'address']], true)
  expect(read(text, raw).map((s) => s.query)).toEqual([
    'Current location',
    '80 Sample Road',
    'closest coffee shop',
  ])
  expect(() =>
    read(text, { ...raw, request: raw.request.filter((s) => s !== 'geocode_place') }),
  ).toThrow('MISSING_ACTION')
  const nearby = proposal('nearest hiking spot')
  expect(
    read('Take me to the nearest hiking spot.', {
      ...nearby,
      request: ['search_nearby_places', 'compute_route'],
    }).at(-1)?.query,
  ).toBe('nearest hiking spot')
  expect(read('Take me to the nearest hiking spot.', nearby).at(-1)?.query).toBe('nearest hiking spot')
  expect(() =>
    read('Take me to MUN.', { ...proposal('MUN'), request: ['search_nearby_places', 'compute_route'] }),
  ).toThrow('MISSING_ACTION')
})
it('respects explicit sequencing while allowing a destination named first', () => {
  const a: Visit = ['West Hall', 'venue'],
    b: Visit = ['Birch Plaza', 'venue']
  expect(() => read('West Hall, then Birch Plaza, then MUN.', proposal('MUN', [b, a]))).toThrow(
    'STOP_ORDER',
  )
  expect(() =>
    read('West Hall, then Birch Plaza, then MUN.', proposal('West Hall', [b, ['MUN', 'venue']])),
  ).toThrow('STOP_ORDER')
  expect(
    read('Take me to MUN. First West Hall, then Birch Plaza.', proposal('MUN', [a, b])),
  ).toHaveLength(4)
  expect(read('Go to MUN after West Hall, then Birch Plaza.', proposal('MUN', [a, b]))).toHaveLength(4)
})
