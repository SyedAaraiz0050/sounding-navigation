import { it, expect } from 'vitest'
import { addressMatch, isAddressCorrection } from '../domain/address'
import { alternativeStreet, resolveAddress } from '../server/address'
import { Fault } from '../server/fault'
import type { Place } from '../domain/trip'
import streets from '../knowledge/streets.json' with { type: 'json' }

// Street names are public. Civic numbers, IDs and positions are test fixtures.
// Never send a test address to a provider.
const row = (name: string, id = 'fictional'): Place => ({
  id,
  name,
  address: '',
  parking: null,
  credits: [],
  point: { lat: 47.55, lng: -52.72 },
})
const typed = '9999A Vater Street'
const corrected = "9999A Water Street, St. John's"
const actual = row("9999A Water St, St. John's, NL, Canada")

it('recognizes abbreviations and punctuation without flagging a correction', () => {
  expect(isAddressCorrection('9999A Water Street', actual)).toBe(false)
  expect(addressMatch('9999a Water St., St. John’s', actual)).toBe('match')
  expect(addressMatch("700 St George's Ct", row('700 St. George’s Court, St. John’s, NL'))).toBe('match')
  expect(addressMatch('700 George St W.', row('700 George Street West'))).toBe('match')
})
it('distinguishes altered names from total mismatches using a verified civic number', () => {
  expect(isAddressCorrection(typed, actual)).toBe(true)
  expect(isAddressCorrection(typed, { name: 'Public test site', address: actual.name })).toBe(true)
  for (const s of [
    '9999B Water St',
    'Water Street',
    '9999A Water Rd',
    '9999A Water Street W',
    '9999A Harbour Drive',
  ])
    expect(addressMatch(typed, row(s))).toBe('reject')
})
it('limits dictionary candidates to unambiguous local spellings and preserves the civic prefix', () => {
  expect(alternativeStreet(typed)).toBe(corrected)
  expect(alternativeStreet('9999 Wtaer St.')).toBe("9999 Water Street, St. John's")
  expect(alternativeStreet('Dukcworth Street')).toBe("Duckworth Street, St. John's")
  expect(alternativeStreet('Kenmont Rd')).toBe("Kenmount Road, St. John's")
  for (const s of [
    'Water Street',
    'Xerry Street',
    'Vater Street, Mount Pearl',
    'Water',
    '9 Rd',
    'Not a nearby street at all',
    '9999 Watr Rd, Elsewhere',
  ])
    expect(alternativeStreet(s)).toBeUndefined()
})
it('avoids retry on an exact local match and ranks exact results before suggestions', async () => {
  let calls = 0
  const alt = row('9999A Vater Street', 'requested')
  const options = await resolveAddress(typed, async () => {
    calls++
    return [actual, alt, alt]
  })
  expect(options).toEqual([alt])
  expect(calls).toBe(1)
})
it('keeps a provider spelling correction visible for explicit user choice', async () => {
  let calls = 0
  const options = await resolveAddress(typed, async () => {
    calls++
    return [row('9999B Vater St', 'wrong-house'), actual]
  })
  expect(options).toEqual([actual])
  expect(calls).toBe(1)
  expect(isAddressCorrection(typed, options[0]!)).toBe(true)
})
it('tries one independent guarded search after an empty result, never creating a point from the dictionary', async () => {
  const queries: string[] = []
  const options = await resolveAddress(typed, async (q) => {
    queries.push(q)
    return q === corrected ? [actual] : []
  })
  expect(queries).toEqual([typed, corrected])
  expect(options).toEqual([actual])
  expect(isAddressCorrection(typed, options[0]!)).toBe(true)
})
it('ignores different house numbers, a second spelling change and out-of-region results', async () => {
  const queries: string[] = []
  const options = await resolveAddress(typed, async (q) => {
    queries.push(q)
    return [
      row('9999B Water Street', 'wrong-house'),
      row('9999A Voter Street', 'other'),
      { ...actual, point: { lat: 0, lng: 0 } },
    ].filter((r) => r.id !== 'other' || q === corrected)
  })
  expect(queries).toEqual([typed, corrected])
  expect(options).toEqual([])
})
it('cannot bypass exhausted quota or retry provider failures', async () => {
  for (const code of ['MAP_LIMIT', 'MAP_REJECTED', 'MAP_UNAVAILABLE', 'MAP_TIMEOUT']) {
    let calls = 0
    const error = new Fault(code)
    await expect(
      resolveAddress(typed, async () => {
        calls++
        throw error
      }),
    ).rejects.toBe(error)
    expect(calls).toBe(1)
  }
  let calls = 0
  await expect(
    resolveAddress(typed, async () => {
      if (++calls === 1) throw new Fault('PLACE_UNAVAILABLE', 404)
      throw new Fault('MAP_LIMIT', 429)
    }),
  ).rejects.toMatchObject({ code: 'MAP_LIMIT' })
  expect(calls).toBe(2)
})
it('declines tied, missing or unrelated suggestions without another request', async () => {
  for (const q of [
    '9999 Xoyle Street',
    '9999 Water Street',
    '9999 Xower Street',
    '9999 Vater Street, Elsewhere',
  ]) {
    let calls = 0
    expect(
      await resolveAddress(q, async () => {
        calls++
        return []
      }),
    ).toEqual([])
    expect(calls).toBe(1)
  }
})
it('uses a city spelling list without numeric or coordinate data', () => {
  expect(new Set(streets).size).toBe(streets.length)
  expect(streets.every((s) => /^[\p{L} '.-]+$/u.test(s))).toBe(true)
  expect(streets).toEqual(expect.arrayContaining(['Berry Street', 'Kerry Street', 'Water Street']))
})
