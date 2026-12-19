import { type Maps } from '../server/maps'
import { type Point, type Place, metres } from '../domain/trip'
// Fictional locations, synthetic coordinates and times. Use only in the isolated test runtime.
const item = (
  id: string,
  name: string,
  lat: number,
  lng: number,
  parking: boolean | null = null,
): Place => ({
  id,
  name,
  address: 'Test district · synthetic',
  point: { lat, lng },
  parking,
  credits: [],
})
export const fixtures = [
  item('museum', 'Museum fixture', 47.565, -52.705),
  item('mall', 'Shopping centre fixture', 47.574, -52.76),
  item('mall2', 'Second centre fixture', 47.59, -52.75),
  item('fuel', 'Fuel fixture', 47.571, -52.727),
  item('fuel2', 'Alternative fuel fixture', 47.575, -52.732),
  item('coffee', 'Coffee fixture', 47.573, -52.748),
  item('pharmacy', 'Pharmacy fixture', 47.576, -52.738),
]
export function stubMaps(
  options: { emptyOnce?: boolean; failedRoute?: boolean; badLeg?: boolean } = {},
) {
  const calls: string[] = []
  const maps: Maps = {
    label: 'Test fixture',
    async find({ stop, wide, knownId }) {
      calls.push('find:' + stop.slot + (wide ? ':wide' : ''))
      if (knownId) return fixtures.filter((i) => i.id === knownId)
      if (/nowhere|unknown|invented|no matches/i.test(stop.query)) return []
      if (options.emptyOnce && stop.kind === 'fuel' && !wide) return []
      let id = stop.kind as string
      if (['address', 'venue'].includes(id))
        id =
          /museum|room|start/i.test(stop.query) || stop.slot === 'start'
            ? 'museum'
            : /gas|fuel/i.test(stop.query)
              ? 'fuel'
              : /pharmacy/i.test(stop.query)
                ? 'pharmacy'
                : /coffee|café/i.test(stop.query)
                  ? 'coffee'
                  : 'mall'
      return fixtures.filter((i) => i.id.startsWith(id))
    },
    async route(stops) {
      calls.push('route:' + stops.map((s) => s.id ?? 'fix').join(','))
      if (options.failedRoute) throw new Error('sensitive-provider-canary')
      const legs = stops.slice(1).map((s, i) => {
        const a = stops[i]!.point,
          b = s.point,
          line: Point[] = [
            a,
            { lat: a.lat + 0.65 * (b.lat - a.lat) + 0.0009, lng: a.lng + 0.29 * (b.lng - a.lng) },
            { lat: a.lat + 0.61 * (b.lat - a.lat), lng: a.lng + 0.62 * (b.lng - a.lng) },
            b,
          ]
        const distance = Math.round(line.slice(1).reduce((n, p, j) => n + metres(line[j]!, p), 0))
        return { line, ms: Math.ceil(distance / 8) * 1000, distance }
      })
      return {
        drive: { legs: options.badLeg ? [] : legs, fallback: true, source: 'Test fixture' },
        encoded: 'synthetic',
      }
    },
  }
  return { maps, calls }
}
