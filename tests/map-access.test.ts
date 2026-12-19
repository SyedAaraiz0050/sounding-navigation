import { expect, it } from 'vitest'
import { mapAccess } from '../server/map-access'
const server = 'test-server-'.repeat(3)
const browser = 'test-browser-'.repeat(3)
const good = {
  MAPS_ENABLED: 'true',
  MAPS_DEMO_VERIFIED: 'true',
  MAPS_BROWSER_RESTRICTED: 'true',
  GOOGLE_MAPS_SERVER_KEY: server,
  GOOGLE_MAPS_BROWSER_KEY: browser,
  GOOGLE_MAP_ID: 'DEMO_MAP_ID',
}
it('never offers a server credential to the SDK, including in test and preview deployments', () => {
  expect(mapAccess(good, true).client).toEqual({ browserKey: browser, mapId: 'DEMO_MAP_ID' })
  expect(JSON.stringify(mapAccess(good, true).client)).not.toContain(server)
  expect(mapAccess(good, false).client).toBeUndefined()
  for (const override of [
    { GOOGLE_MAPS_BROWSER_KEY: '' },
    { GOOGLE_MAPS_BROWSER_KEY: server },
    { GOOGLE_MAPS_BROWSER_KEY: ' ' + server + ' ' },
    { GOOGLE_MAPS_BROWSER_KEY: 'X' + server },
    { GOOGLE_MAP_ID: server },
    { MAPS_BROWSER_RESTRICTED: 'false' },
    { MAPS_DEMO_VERIFIED: 'false' },
    { MAPS_ENABLED: 'false' },
  ]) {
    expect(mapAccess({ ...good, ...override }, true)).toEqual({
      enabled: false,
      serverKey: '',
      client: undefined,
    })
  }
})
