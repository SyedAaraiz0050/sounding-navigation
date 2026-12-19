import { stopLimit, tripOnly, scopeWarning, scopePause, type Capacity } from '../domain/trip'
export type Session = {
  csrf: string
  expires: string
  capacity: Capacity
  validation?: boolean
  synthetic: boolean
  aiEnabled: boolean
  voiceEnabled?: boolean
  saveHistory: boolean
  enabled: boolean
}
let csrf = ''
export class Problem extends Error {
  constructor(
    public code: string,
    public after?: number,
  ) {
    super(code)
  }
}
// Mutations have atomic receipts. A connection can disappear after COMMIT but before
// the browser has received the response. Only an identical, deliberate retry may
// reuse that key. No raw form values or response objects are kept here.
const uncertain = new Map<string, string>()
function hasReceipt(path: string) {
  return /^(?:preferences|me|history(?:\/[\da-f-]+)?|drafts(?:\/[\da-f-]+)?|trips(?:\/[\da-f-]+\/(?:revisions|progress|confirmations))?)$/.test(
    path,
  )
}
async function fingerprint(data: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
export async function api<T>(
  path: string,
  body?: object,
  options: { method?: string; version?: number; key?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const { method = body ? 'POST' : 'GET', version, signal, key } = options
  const headers: Record<string, string> = {}
  const payload = body ? JSON.stringify(body) : undefined
  const stamp =
    method !== 'GET' && !key && hasReceipt(path)
      ? await fingerprint(JSON.stringify([csrf, path, method, version, payload]))
      : undefined
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    headers['Idempotency-Key'] = key ?? (stamp && uncertain.get(stamp)) ?? crypto.randomUUID()
    headers['X-CSRF-Token'] = csrf
    if (version !== undefined) headers['If-Match'] = '"' + version + '"'
  }
  if (stamp) {
    if (uncertain.size >= 16 && !uncertain.has(stamp)) uncertain.delete(uncertain.keys().next().value!)
    uncertain.set(stamp, headers['Idempotency-Key']!)
  }
  try {
    const response = await fetch('/api/v1/' + path, {
      method,
      headers,
      body: payload,
      signal: signal ?? AbortSignal.timeout(17000),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
    })
    const data = response.status === 204 ? undefined : await response.json()
    if (stamp && (response.ok || (response.status < 500 && response.status !== 429)))
      uncertain.delete(stamp)
    if (!response.ok) throw new Problem(data.code, data.after)
    if (path === 'session' || path === 'sessions') {
      if (csrf !== data.csrf) uncertain.clear()
      csrf = data.csrf
    } else if (path === 'me') {
      csrf = ''
      uncertain.clear()
    }
    return data as T
  } catch (error) {
    if (stamp && uncertain.has(stamp) && !(error instanceof Problem))
      throw new Problem('WRITE_UNCERTAIN')
    throw error
  }
}
const hints: Record<string, string> = {
  STOP_LIMIT: stopLimit,
  TRIP_ONLY: tripOnly,
  SCOPE_PAUSED: scopePause,
  SCOPE_WARNING: scopeWarning,
  VOICE_NOISE: 'That sounded unclear. Please try again.',
  VOICE_UNVERIFIED: 'I couldn’t verify the spoken response. Your trip is unchanged. Please try again.',
  VOICE_TIMEOUT: 'The voice connection took too long. Your trip is unchanged.',
  VOICE_LIMIT: 'Voice has reached its demo allowance. Continue with the trip controls.',
  VOICE_UNAVAILABLE:
    'Voice is temporarily unavailable. Your trip is unchanged. Continue with the trip controls.',
  START_CHANGED:
    'I couldn’t verify the original location for this return. Start a new trip to change it.',
  WRITE_UNCERTAIN:
    'The connection dropped before we could verify the change. Retry the same action to check its result.',
  MAP_UNAVAILABLE:
    'The map service is temporarily unavailable. Your stops are still here. Try again later.',
  MAP_TIMEOUT: 'The map service took too long. Your stops are still here. Try again.',
  SERVICE_COOLDOWN: 'The provider is pausing requests. Your trip is unchanged.',
  BUSY: 'A request is already in progress. Let it finish before trying again.',
  PLACE_UNAVAILABLE: 'This result is no longer available. Choose a different place.',
  SELECT_ORIGIN: 'Choose a starting point first.',
  TRIP_EXPIRED: 'This trip is closed. Start another trip to get a new route.',
  JOURNEY_EXPIRED: 'This planning session expired. Close it to plan again.',
  DRAFT_EXPIRED: 'The draft has expired. Reopen the trip or start a new one.',
  RECEIPT_EXPIRED: 'That version is no longer available. Refresh your trip.',
  DRAFT_EXISTS: 'There’s already an open draft. Return to it before trying another request.',
  CONSTRAINT_CHANGED:
    'This change would alter a requirement. Review the stops and deadline in Addresses.',
  VISITED_STOP: 'A visited stop cannot be changed.',
  INVALID_CHOICE: 'This place could not be verified. Search for it again.',
  USE_EDITOR:
    'I couldn’t turn this request into a safe route. Your original words are below. Add or correct the stops to continue.',
  INVALID_CODE: 'That code didn’t match. Check the code and try again.',
  SESSION_EXPIRED: 'Your session expired. Unlock again to start a trip.',
  UNAUTHORIZED: 'Unlock again to continue.',
  DEMO_LIMIT_REACHED: 'All shared trip starts have been used. You can still open history or evaluation.',
  STARTS_PAUSED: 'New trips are paused. Try again later.',
  MAP_DISABLED: 'Map services are paused. Your entries are still here.',
  MAP_LIMIT:
    'The free map allowance is temporarily full. Keep this trip open or try again after the reset.',
  DAILY_LIMIT: 'Today’s shared starts have been used. You can continue an existing trip.',
  START_BURST: 'This session has started two trips in ten minutes. You can still edit an existing plan.',
  START_NETWORK_HOUR:
    'This network has reached eight trip starts in an hour, including other sessions. You can continue an existing trip.',
  SLOW_DOWN: 'Too many attempts. Please wait before trying again.',
  QUOTE_EXPIRED: 'That estimate expired. Refresh the route before confirming.',
  NO_ROUTE: 'No driving route connected these stops. Check the order or try another place.',
  MAP_INVALID: 'The route data was incomplete. Try again or change a stop.',
  MAP_REJECTED: 'The map service declined this lookup. Please try later.',
  OUTSIDE_REGION: 'This demonstration covers St. John’s and nearby communities. Choose a local start.',
  LOCATION_REQUIRED: 'Choose a start or share your current location.',
  STALE_REVISION: 'This trip changed in another tab. Reopen the current trip before editing.',
  REPEATED_PLACE: 'Two stops in a row are the same. Pick another location or remove a stop.',
  NEW_JOURNEY_REQUIRED: 'Start a new trip to change your confirmed start or destination.',
  DEADLINE_MISSED: 'That arrival time is no longer feasible. Refresh the estimate or edit the deadline.',
  INVALID_INPUT: 'Check the addresses, times and stop details, then try again.',
  AI_DISABLED: 'The planner is offline. Your request is here. Continue with addresses.',
  AI_TIMEOUT: 'The planner took too long. Your request is saved here. Retry or fill in the stops below.',
  AI_UNAVAILABLE: 'The planner didn’t respond. Retry or fill in the stops below.',
  AI_LIMIT: 'The AI allowance has been reached. Continue with addresses.',
  SELECT_PLACE: 'Choose a verified location for every stop.',
  CHECK_DEADLINE: 'Choose a deadline in the next seven days.',
}
export function explain(e: unknown) {
  if (e instanceof Problem) {
    const wait = e.after
      ? e.after >= 3600
        ? ' Retry in about ' + Math.ceil(e.after / 3600) + ' h.'
        : e.after >= 60
          ? ' Retry in ' + Math.ceil(e.after / 60) + ' min.'
          : ' Retry in ' + e.after + ' seconds.'
      : ''
    return (hints[e.code] ?? 'We couldn’t finish that step. Your trip is unchanged. Try again.') + wait
  }
  return navigator.onLine
    ? 'The service didn’t respond. Your entries are still here. Try again.'
    : 'You’re offline. Reconnect to refresh this trip.'
}
