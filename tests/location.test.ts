import { expect, it, vi } from 'vitest'
import { locateStart, startEstimate, accuracyText } from '../web/location'
import { initialTracking, routeIndex, track } from '../domain/navigation'
import { fixtures } from './fixtures'

const sample = (accuracy: number, age = 0) =>
  ({
    coords: { latitude: fixtures[0]!.point.lat, longitude: fixtures[0]!.point.lng, accuracy },
    timestamp: Date.now() - age,
  }) as GeolocationPosition
const deny = { code: 1 } as GeolocationPositionError
const unavailable = { code: 2 } as GeolocationPositionError

it('uses a coarse position for planning as soon as available, improves only while active and keeps weak fixes out of auto-rerouting', () => {
  const accept = vi.fn(),
    fail = vi.fn()
  let refine!: PositionCallback
  const getCurrentPosition = vi.fn((done: PositionCallback) => done(sample(1250)))
  const clearWatch = vi.fn()
  const watchPosition = vi.fn((cb: PositionCallback) => {
    refine = cb
    return 8
  })
  const stop = locateStart({ getCurrentPosition, watchPosition, clearWatch }, accept, fail)
  expect(getCurrentPosition).toHaveBeenCalledWith(
    expect.any(Function),
    expect.any(Function),
    expect.objectContaining({ enableHighAccuracy: true, maximumAge: 0 }),
  )
  expect(accept).toHaveBeenCalledWith(expect.objectContaining({ radius: 1250 }), true)
  expect(accuracyText(1250)).toContain('1.3 km')
  refine(sample(1800))
  refine(sample(36))
  expect(accept).toHaveBeenCalledTimes(2)
  expect(accept).toHaveBeenLastCalledWith(expect.objectContaining({ radius: 36 }), false)
  stop()
  refine(sample(4))
  expect(accept).toHaveBeenCalledTimes(2)
  expect(clearWatch).toHaveBeenCalledWith(8)
  expect(fail).not.toHaveBeenCalled()
  const now = Date.now()
  const weak = track(
    initialTracking(now),
    { ...fixtures[0]!.point, accuracy: 1250, at: now },
    routeIndex([fixtures[0]!.point, fixtures[1]!.point]),
    now,
  )
  expect(weak.accepted).toBe(false)
  expect(weak.request).toBeUndefined()
})
it('tries a bounded system estimate when high accuracy fails but never retries permission denial', () => {
  const receive = vi.fn(),
    fail = vi.fn(),
    clearWatch = vi.fn(),
    watchPosition = vi.fn()
  const getCurrentPosition = vi
    .fn<Geolocation['getCurrentPosition']>()
    .mockImplementationOnce((_, err) => err?.(unavailable))
    .mockImplementationOnce((done) => done(sample(12, 40000)))
  locateStart({ getCurrentPosition, clearWatch, watchPosition }, receive, fail)
  expect(getCurrentPosition).toHaveBeenCalledTimes(2)
  expect(receive).toHaveBeenCalledOnce()
  expect(fail).not.toHaveBeenCalled()
  getCurrentPosition.mockImplementationOnce((_, err) => err?.(deny))
  locateStart({ getCurrentPosition, clearWatch, watchPosition }, receive, fail)
  expect(getCurrentPosition).toHaveBeenCalledTimes(3)
  expect(fail).toHaveBeenCalledWith('denied')
  expect(watchPosition).not.toHaveBeenCalled()
})
it('keeps the reported estimate local and never substitutes a fake origin', () => {
  expect(startEstimate(sample(5, 122000))).toBe('unavailable')
  expect(startEstimate(sample(5, -60000))).toBe('unavailable')
  expect(startEstimate(sample(0))).toMatchObject({ radius: null })
  const other = sample(20)
  Object.assign(other.coords, { latitude: other.coords.latitude + 10 })
  expect(startEstimate(other)).toBe('outside')
  const recv = vi.fn(),
    fail = vi.fn()
  let later!: PositionCallback
  const stop = locateStart(
    {
      getCurrentPosition(cb) {
        later = cb
      },
      clearWatch: vi.fn(),
      watchPosition: vi.fn(),
    },
    recv,
    fail,
  )
  stop()
  later(sample(5))
  expect(recv).not.toHaveBeenCalled()
})
