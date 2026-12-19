// The credential for server REST requests is never eligible for the SDK response.
// We require an operator attestation after API + site restrictions have been checked.
export function mapAccess(e: NodeJS.ProcessEnv, reviewEnvironment: boolean) {
  const key = e.GOOGLE_MAPS_SERVER_KEY?.trim() ?? ''
  const browser = e.GOOGLE_MAPS_BROWSER_KEY?.trim() ?? ''
  const id = e.GOOGLE_MAP_ID?.trim() ?? ''
  const valid = (v: string) => /^[a-zA-Z0-9_-]{25,80}$/.test(v)
  const ready =
    e.MAPS_ENABLED === 'true' &&
    e.MAPS_DEMO_VERIFIED === 'true' &&
    e.MAPS_BROWSER_RESTRICTED === 'true' &&
    reviewEnvironment &&
    valid(key) &&
    valid(browser) &&
    key !== browser &&
    browser.indexOf(key) === -1 &&
    (id === 'DEMO_MAP_ID' || /^[a-f0-9]{12,40}$/i.test(id)) &&
    !id.includes(key)
  return {
    enabled: ready,
    serverKey: ready ? key : '',
    client: ready ? { browserKey: browser, mapId: id } : undefined,
  }
}
