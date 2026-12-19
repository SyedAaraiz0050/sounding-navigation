import { z } from 'zod'
import polyline from '@googlemaps/polyline-codec'
import { resolveAddress } from './address'
import { isNearbyEnd, searchPhrase } from '../domain/nearby'
import { localHint } from '../domain/local-places'
import { near, tims } from './scope'
import {
  inRegion,
  maxStops,
  metres,
  place,
  point,
  verifiedDrive,
  type Drive,
  type Place,
  type Stop,
  type Point,
} from '../domain/trip'
import { type Context, beforeCall, recordHealth } from './quota'
import { tx } from './db'
import type { Config } from './security'
import { trace, type Stage } from './telemetry'
import { Fault, requireThat } from './fault'

export type Waypoint = { id?: string; point: Point }
export type Search = { stop: Stop; wide: boolean; line?: string; anchor?: Point; knownId?: string }
export type MapService = 'geocode' | 'places' | 'routes'
export interface Maps {
  label: Drive['source']
  reverse?(p: Point, signal: AbortSignal): Promise<string | null>
  find(input: Search, signal: AbortSignal): Promise<Place[]>
  route(stops: Waypoint[], signal: AbortSignal): Promise<{ drive: Drive; encoded?: string }>
}
const latLng = (p: Point) => ({ latitude: p.lat, longitude: p.lng })
const geo = z
  .object({ latitude: z.number(), longitude: z.number() })
  .transform((p) => point.parse({ lat: p.latitude, lng: p.longitude }))
const addr = z.object({
  placeId: z.string(),
  formattedAddress: z.string(),
  location: geo,
  granularity: z.string().optional(),
})
const poi = z.object({
  id: z.string(),
  displayName: z.object({ text: z.string() }),
  formattedAddress: z.string().optional(),
  location: geo,
  accessibilityOptions: z.object({ wheelchairAccessibleParking: z.boolean().optional() }).optional(),
  attributions: z
    .array(z.object({ provider: z.string(), providerUri: z.string().optional() }))
    .optional(),
})
function normalize(p: z.infer<typeof poi>): Place {
  return place.parse({
    id: p.id,
    name: p.displayName.text,
    address: p.formattedAddress ?? '',
    point: p.location,
    parking: p.accessibilityOptions?.wheelchairAccessibleParking ?? null,
    credits: (p.attributions ?? []).map((a) => ({ provider: a.provider, uri: a.providerUri ?? null })),
  })
}
const encoded = z
  .string()
  .min(2)
  .max(100000)
  .regex(/^[?-~]+$/)
const googleRoute = z.object({
  routes: z
    .array(
      z.object({
        legs: z.array(
          z.object({
            distanceMeters: z.number().int().nonnegative(),
            duration: z.string().regex(/^\d+(?:\.\d{1,9})?s$/),
            polyline: z.object({ encodedPolyline: encoded }),
          }),
        ),
        polyline: z.object({ encodedPolyline: encoded }),
      }),
    )
    .optional(),
  fallbackInfo: z.unknown().optional(),
})
const fields = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'attributions',
  'accessibilityOptions',
]
export function googleMaps(key: string, send: typeof fetch = fetch): Maps {
  const request = async (url: string, mask: string, signal: AbortSignal, body?: unknown) => {
    const res = await send(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': mask, 'Content-Type': 'application/json' },
      signal,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      if (res.status === 429)
        throw new Fault(
          'MAP_LIMIT',
          429,
          'wait',
          Math.max(86400, Number(res.headers.get('retry-after')) || 0),
        )
      if (res.status === 404) throw new Fault('PLACE_UNAVAILABLE', 422, 'edit')
      if (res.status >= 500) throw new Fault('MAP_UNAVAILABLE', 503, 'retry')
      throw new Fault('MAP_REJECTED', 503, 'edit')
    }
    const raw = await res.text()
    requireThat(raw.length < 1500000, 'MAP_INVALID', 502)
    return JSON.parse(raw) as unknown
  }
  return {
    label: 'Google Maps',
    async reverse(p, signal) {
      const url = 'https://geocode.googleapis.com/v4/geocode/location/' + p.lat + ',' + p.lng
      const data = z
        .object({ results: z.array(addr).optional() })
        .parse(
          await request(
            url,
            'results.placeId,results.formattedAddress,results.location,results.granularity',
            signal,
          ),
        )
      // A reverse match labels an estimate. It does not move the route start or
      // assert the device is at a particular building.
      const matched = (data.results ?? []).filter(
        (r) =>
          inRegion(r.location) &&
          r.formattedAddress.length <= 300 &&
          r.granularity !== 'APPROXIMATE' &&
          metres(r.location, p) < 500,
      )
      matched.sort((a, b) => metres(a.location, p) - metres(b.location, p))
      return matched[0]?.formattedAddress ?? null
    },
    async find({ stop, wide, line, anchor, knownId }, signal) {
      if (knownId) {
        const result = normalize(
          poi.parse(
            await request(
              'https://places.googleapis.com/v1/places/' + encodeURIComponent(knownId),
              fields.join(','),
              signal,
            ),
          ),
        )
        requireThat(result.id === knownId, 'PLACE_CHANGED')
        return [result]
      }
      if (stop.kind === 'address') {
        const q = new URLSearchParams({
          'address.addressLines': stop.query,
          'address.administrativeArea': 'NL',
          'address.regionCode': 'CA',
        })
        const data = z
          .object({ results: z.array(addr).optional() })
          .parse(
            await request(
              'https://geocode.googleapis.com/v4/geocode/address?' + q,
              'results.placeId,results.formattedAddress,results.location,results.granularity',
              signal,
            ),
          )
        return (data.results ?? [])
          .filter((p) => p.granularity !== 'APPROXIMATE')
          .map((p) =>
            place.parse({
              id: p.placeId,
              name: p.formattedAddress,
              address: '',
              point: p.location,
              parking: null,
              credits: [],
            }),
          )
      }
      const kinds: Record<string, string> = { fuel: 'gas_station', coffee: 'cafe', pharmacy: 'pharmacy' }
      const nearby = isNearbyEnd(stop)
      const branded = tims.test(stop.query)
      const hint = stop.kind === 'venue' && !nearby ? localHint(stop.query) : undefined
      const distance = !!anchor && (nearby || near.test(stop.query) || !line)
      const kind = !branded ? kinds[stop.kind] : undefined
      const proximity =
        line && !wide
          ? { searchAlongRouteParameters: { polyline: { encodedPolyline: line } } }
          : anchor
            ? {
                locationBias: {
                  circle: { center: latLng(anchor), radius: wide ? 12000 : branded ? 1000 : 3500 },
                },
              }
            : {}
      const raw = await request(
        'https://places.googleapis.com/v1/places:searchText',
        fields.map((f) => 'places.' + f).join(','),
        signal,
        {
          textQuery: branded
            ? 'Tim Hortons'
            : anchor
              ? searchPhrase(stop.query)
              : (hint?.term ?? stop.query) + ", St. John's, NL, Canada",
          ...(distance && !branded && (nearby || kind) ? { rankPreference: 'DISTANCE' } : {}),
          pageSize: branded && distance ? 20 : nearby ? 10 : 5,
          regionCode: 'CA',
          languageCode: 'en',
          ...(kind ? { includedType: kind, strictTypeFiltering: true } : {}),
          ...proximity,
        },
      )
      const parsed = z.object({ places: z.array(poi).optional() }).parse(raw)
      const results = (parsed.places ?? [])
        .map(normalize)
        .filter((p) => (!branded || tims.test(p.name)) && (!hint || hint.match.test(p.name)))
      if (!distance && !hint) {
        const exact = (name: string) =>
          name.trim().toLowerCase().replace(/^the /, '') ===
          stop.query.trim().toLowerCase().replace(/^the /, '')
        results.sort((a, b) => Number(exact(b.name)) - Number(exact(a.name)))
      }
      // Text Search may limit or bias its result set. Distance is straight-line
      // from the last selection, never presented as an exhaustive or fastest route.
      if (distance && anchor) {
        results.sort((a, b) => metres(anchor, a.point) - metres(anchor, b.point))
        if (nearby || branded)
          return results.filter((p) => metres(anchor, p.point) <= (wide ? 40000 : 15000))
      }
      return results
    },
    async route(stops, signal) {
      const refs = stops.map((s) =>
        s.id ? { placeId: s.id } : { location: { latLng: latLng(s.point) } },
      )
      const raw = await request(
        'https://routes.googleapis.com/directions/v2:computeRoutes',
        'routes.legs.duration,routes.legs.distanceMeters,routes.legs.polyline.encodedPolyline,routes.polyline.encodedPolyline,fallbackInfo',
        signal,
        {
          origin: refs[0],
          destination: refs.at(-1),
          intermediates: refs.slice(1, -1),
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          optimizeWaypointOrder: false,
          polylineQuality: 'HIGH_QUALITY',
          computeAlternativeRoutes: false,
        },
      )
      const result = googleRoute.parse(raw)
      const route = result.routes?.[0]
      requireThat(route, 'NO_ROUTE', 422, 'edit')
      const legs = route.legs.map((l) => ({
        distance: l.distanceMeters,
        ms: Math.ceil(Number(l.duration.slice(0, -1)) * 1000),
        line: polyline.decode(l.polyline.encodedPolyline, 5).map(([lat, lng]) => ({ lat, lng })),
      }))
      return {
        drive: verifiedDrive(
          { legs, fallback: !!result.fallbackInfo, source: 'Google Maps' },
          stops.map((s) => s.point),
        ),
        encoded: route.polyline.encodedPolyline,
      }
    },
  }
}

export function tools(config: Config, maps: Maps, id: Context) {
  let attempts = 0,
    retried = false
  async function read<T>(
    service: MapService,
    stage: Stage,
    fn: (signal: AbortSignal) => Promise<T>,
    retry = false,
  ): Promise<T> {
    requireThat(
      ++attempts <= 11 && config.mapEnabled && Date.now() < config.expires,
      'MAP_DISABLED',
      503,
    )
    if (!config.synthetic) await tx(config.pool, (db) => beforeCall(db, id, service))
    const start = performance.now()
    const signal = AbortSignal.timeout(3100)
    try {
      const value = await fn(signal)
      if (!config.synthetic) await recordHealth(config.pool, service, true)
      await trace(config.pool, {
        stage,
        outcome: Array.isArray(value) && !value.length ? 'empty' : 'ok',
        elapsed: performance.now() - start,
        attempt: retry ? 2 : 1,
      })
      return value
    } catch (e) {
      const f =
        e instanceof Fault
          ? e
          : new Fault(
              signal.aborted
                ? 'MAP_TIMEOUT'
                : e instanceof TypeError
                  ? 'MAP_UNAVAILABLE'
                  : 'MAP_INVALID',
              502,
              'retry',
            )
      await trace(config.pool, {
        stage,
        outcome: signal.aborted ? 'timeout' : 'invalid',
        elapsed: performance.now() - start,
        attempt: retry ? 2 : 1,
      })
      if (!config.synthetic && (f.status >= 500 || f.status === 429))
        await recordHealth(config.pool, service, false, f.after)
      if (f.code === 'MAP_UNAVAILABLE' && !retried && !signal.aborted) {
        retried = true
        await new Promise((resolve) => setTimeout(resolve, 120 + Math.random() * 120))
        return read(service, stage, fn, true)
      }
      throw f
    }
  }
  return {
    reverse(p: Point) {
      return maps.reverse
        ? read('geocode', 'reverse_geocode', (signal) => maps.reverse!(p, signal))
        : Promise.resolve(null)
    },
    find(input: Search) {
      const s = input.stop
      if (!config.synthetic && s.kind === 'address' && !input.knownId) {
        return resolveAddress(s.query, (query) =>
          read('geocode', 'geocode_place', async (signal) =>
            z
              .array(place)
              .max(20)
              .parse(await maps.find({ ...input, stop: { ...s, query } }, signal)),
          ),
        )
      }
      return read(
        s.kind === 'address' && !input.knownId ? 'geocode' : 'places',
        isNearbyEnd(s) || ['fuel', 'pharmacy', 'coffee'].includes(s.kind)
          ? 'search_nearby_places'
          : 'geocode_place',
        async (signal) => {
          const choices = z
            .array(place)
            .max(20)
            .parse(await maps.find(input, signal))
          const distinct = choices.filter(
            (p, i) => inRegion(p.point) && choices.findIndex((t) => t.id === p.id) === i,
          )
          if (input.anchor && isNearbyEnd(s)) {
            const centre = input.anchor
            distinct.sort((a, b) => metres(centre, a.point) - metres(centre, b.point))
          }
          return distinct.slice(0, 3)
        },
      )
    },
    route(points: Waypoint[]) {
      requireThat(
        points.length >= 2 && points.length <= maxStops + 2 && points.every((p) => inRegion(p.point)),
        'OUTSIDE_REGION',
      )
      return read('routes', 'compute_route', async (signal) => {
        const r = await maps.route(points, signal)
        return {
          drive: verifiedDrive(
            r.drive,
            points.map((p) => p.point),
          ),
          encoded: r.encoded,
        }
      })
    },
  }
}
