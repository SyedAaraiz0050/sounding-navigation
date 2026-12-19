import { it, expect } from 'vitest'
import { localHint, routePoint } from '../domain/local-places'
import { inputStop } from '../domain/trip'
import { googleMaps } from '../server/maps'

it('limits university aliases to the intended building and avoids unrelated libraries', () => {
  const library = localHint('Memorial Library')!
  expect(library.term).toContain('Queen Elizabeth II')
  expect(library.match.test('Queen Elizabeth II Library')).toBe(true)
  expect(library.match.test('A.C. Hunter Public Library')).toBe(false)
  expect(localHint('M.U.N. Library')).toEqual(library)
  expect(localHint('memorial university main library')).toEqual(library)
  expect(localHint('MUN')?.match.test('Memorial University')).toBe(true)
  expect(localHint('Memorial University Centre')?.match.test('MUN University Centre')).toBe(true)
  for (const name of [
    'library',
    'Memorial Health Sciences Library',
    'War Memorial Library',
    'Memorial University Botanical Garden',
    'MUN shuttle',
    'Pippy Park',
  ])
    expect(localHint(name)).toBeUndefined()
})

it('uses the official name as a query hint, never creates a missing provider match', async () => {
  let query = '',
    exists = true
  const maps = googleMaps('synthetic', async (_url, init) => {
    query = JSON.parse(String(init?.body)).textQuery
    const convert = (text: string) => ({
      displayName: { text },
      id: 'lib-' + text.length,
      location: { latitude: 47.57, longitude: -52.71 },
    })
    return Response.json({
      places: [convert('Public Library'), ...(exists ? [convert('Queen Elizabeth II Library')] : [])],
    })
  })
  const find = () =>
    maps.find({ stop: inputStop('end', 'Memorial Library'), wide: false }, AbortSignal.timeout(1000))
  expect((await find()).map((p) => p.name)).toEqual(['Queen Elizabeth II Library'])
  expect(query).toMatch(/^Queen Elizabeth II Library, Memorial University/)
  exists = false
  expect(await find()).toEqual([])
})

it('considers a closer branch beyond the first five and filters a distant name match', async () => {
  const anchor = { lat: 47.56, lng: -52.7 }
  let dispatches = 0
  const maps = googleMaps('synthetic', async (_url, init) => {
    const { pageSize, locationBias } = JSON.parse(String(init?.body))
    expect(pageSize).toBe(20)
    expect(locationBias.circle.radius).toBe(1000)
    dispatches++
    const places = [0.02, 0.08, 0.06, 0.07, 0.03, 0.001, 0.25].map((delta, i) => ({
      id: 'store-' + i,
      displayName: { text: 'Tim Hortons' },
      location: { latitude: anchor.lat + delta, longitude: anchor.lng },
    }))
    return Response.json({ places: places.slice(0, pageSize) })
  })
  const options = await maps.find(
    { stop: inputStop('s1', 'nearest Tims', 'coffee'), anchor, wide: false },
    AbortSignal.timeout(1000),
  )
  expect(options[0]?.id).toBe('store-5')
  expect(options.some((p) => p.id === 'store-6')).toBe(false)
  expect(dispatches).toBe(1)
})

it('uses actual drive endpoints for arrival markers and refuses missing geometry', () => {
  const x = { lat: 1, lng: 1 },
    y = { lat: 2, lng: 1 },
    z = { lat: 3, lng: 1 }
  const legs = [{ line: [x, y] }, { line: [y, z] }]
  expect(routePoint(legs, 0)).toBe(x)
  expect(routePoint(legs, 1)).toBe(y)
  expect(routePoint(legs, 2)).toBe(z)
  expect(routePoint(legs.slice(1), 0)).toBe(y)
  expect(routePoint(legs, -1)).toBeUndefined()
  expect(routePoint(legs, 3)).toBeUndefined()
  expect(routePoint(undefined, 0)).toBeUndefined()
})
