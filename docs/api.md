# HTTP API

All application resources live under `/api/v1`. [The client](../web/api.ts) uses same-origin JSON, no redirects and no cache. The examples below use symbolic placeholders for private values and server-generated IDs. They illustrate the wire format. No example contains a live token, provider response or actual coordinate.

## Authentication

```http
POST /api/v1/sessions HTTP/1.1
Origin: http://127.0.0.1:5173
Content-Type: application/json

{"code":"<local code>"}
```

```http
HTTP/1.1 201 Created
Set-Cookie: sounding=<opaque>; Path=/; HttpOnly; SameSite=Lax
Cache-Control: private, no-store

{"csrf":"<csrf token>","expires":"<ISO timestamp>"}
```

Use the exact configured origin. On HTTPS, the cookie name is `__Host-sounding` and the cookie also has `Secure`. The login endpoint creates a new guest owner. Use `GET /session` on a reload to recover the CSRF token, expiry, consent preference, capacity and feature flags for that cookie.

For all remaining non-GET requests include the cookie and these headers. Generate a fresh UUID per new logical action. Repeat a mutation with the **same body, version and key** after an uncertain response. For an operation that can call a provider, a reused key returns a conflict instead of causing another dispatch.

```http
Origin: http://127.0.0.1:5173
Content-Type: application/json
X-CSRF-Token: <csrf token>
Idempotency-Key: <action UUID>
If-Match: "3"
```

`If-Match` is required for versioned operations only. It is the quoted decimal draft version or active trip revision as indicated below. It never means the quote ID. Query strings are rejected. Send a JSON body even for a deletion. The [Express parsers](../server/app.ts) apply these limits before field validation.

| Resource | Maximum request body | Reason |
| --- | ---: | --- |
| `/drafts`, `/trips`, `/places` and their subpaths, plus `/interpret` | 128 KiB | A long itinerary can include several signed place selections. |
| `/voice` | 1,540,096 bytes | Base64 audio plus 4,096 bytes for JSON fields. The [voice handler](../server/voice.ts) checks the session before parsing audio. |
| Other JSON requests, including `/journeys` | 16 KiB | Login and admission use smaller payloads. |

## A trip in six stages

A journey ID identifies one admission. A draft version identifies the proposal being edited. The quote ID identifies one route estimate for that version. The active trip revision changes only when a confirmed trip or its progress changes.

| Action | Value for `If-Match` |
| --- | --- |
| Admit a journey or create its first draft | Omit |
| Search, edit, quote or confirm a draft | Current draft version |
| Propose an amendment to an active trip or record progress | Current active trip revision |
| Ask for arrival guidance | Version of the draft or revision of the trip named by the endpoint |

A revised trip therefore crosses two version checks. Propose against the active revision, then confirm against the new draft version and its exact quote. Discarding the draft leaves the active trip unchanged.

**1. Admit the journey.** `POST /journeys` takes the typed example below, `{"plan":…}` for complete manual entry or `{"voice":true}` when speech is enabled. An intentional submission uses a start before searching. Microphone permission alone does not use one. The model has no control over the admission endpoint.

```json
{ "text": "Take me to the mall with a stop for gas.", "origin": "The Rooms", "gps": false }
```

A 201 returns `{"journey":"<journey UUID>"}`. A retry using the same key returns that same ID. Reusing the key with different parameters is a 409. If that journey is closed or expired, the old receipt can also return 409. It cannot resurrect the trip.

**2. Interpret or enter stops.** `POST /interpret` takes the journey and current state. On amendments include `If-Match` with the active revision. The text endpoint performs a scope check before proposal generation. It can return a targeted `clarify` string and no draft. The optional `reason` values `scope`, `warn`, `pause` and `limit` drive fixed recovery copy. On a new typed request while editing an open draft, include `"replace":{"draft":"<draft UUID>","version":3}`. A stale version fails before a model call. A valid replacement reuses the same journey, checks unchanged selections and invalidates old quotes.

```json
{
  "journey": "<journey UUID>",
  "origin": "The Rooms",
  "text": "Take me to the mall with a stop for gas.",
  "gps": false,
  "amend": false,
  "selected": {}
}
```

A 200 can be a targeted `{"clarify":"<question>"}` or `{"draft":{...},"actions":[...],"clarify":null}`. The destination clarification can accompany a draft used to find choices. An unsupported model response can require manual entry. For a manual request, replace the initial submission with `{"plan":{...}}` and call `POST /drafts` with this body.

```json
{
  "journey": "<journey UUID>",
  "plan": {
    "stops": [
      {"slot":"start","kind":"venue","query":"Museum","minutes":0,"parking":"none","quiet":"none"},
      {"slot":"s1","kind":"fuel","query":"Gas","minutes":5,"parking":"none","quiet":"none"},
      {"slot":"end","kind":"venue","query":"Mall","minutes":0,"parking":"none","quiet":"none"}
    ],
    "deadline": null,
    "strict": false
  },
  "selected": {},
  "explicitEdit": true,
  "reason": "plan"
}
```

The response is a draft with `id`, `journey`, `version`, `base`, `plan` and `ids`. A new manual draft returns 201 and starts at version 1 with base 0. Keep the returned draft, including its updated version. Plans support the `start` slot, up to eight intermediates (`s1` through `s8`) and `end`. A loop’s end is a `return` reference and has no independent place choice. A new leg of a GPS-origin loop may need `home` in the quote request to verify the original starting point.

When a model request loses its response, a user can submit a manual replacement with `explicitEdit: true` and `recoverFrom` set to that lost request’s idempotency UUID. The server checks the original owner, journey, generated draft and version before replacing an existing proposal. A newer edit in another tab wins. An unrelated request cannot authorize the overwrite. The client only retains retry keys and fingerprints in memory.

**3. Resolve one place at a time.** `POST /places/search` requires the current draft version. Resolve the origin first, or supply a valid device fix. Named pickups and explicit proximity searches follow visit order. An along-route category such as “gas on the way” needs a destination to define the search corridor, so the browser may ask for the destination first. A return loop uses the preceding stop as its search anchor. Neither `gps` nor `return` is a valid search target. The [browser](../web/Planner.tsx) chooses lookup order while the [server](../server/journeys.ts) preserves driving order.

```json
{"journey":"<journey UUID>","draft":"<draft UUID>","target":"start","selected":{},"wide":false}
```

The result is `{"target":"start","version":1,"choices":[...]}`. Choices include an ID, name, address, point, parking evidence, credits and a server-generated seal. Empty choices are a valid outcome. A deliberate wider search sets `wide` to true. Do not reuse a choice for a different slot or query. `PATCH /drafts/{draft}` uses the manual draft body above, with the selected choice objects keyed by slot and the last draft version. The returned version advances. Repeat for the remaining stops.

**4. Request a quote.** `POST /drafts/{draft}/quotes` with the latest draft version and the complete sealed selection. For a GPS start include the current `fix` object with numeric `lat` and `lng`. The placeholders below stand for the original choice objects.

```json
{
  "journey": "<journey UUID>",
  "selected": {"start":"<choice object>","s1":"<choice object>","end":"<choice object>"},
  "reason": "plan"
}
```

The response contains `id`, `created`, `expires`, `drive`, `timing` and `issues`. Leg distances are metres, durations are milliseconds and timestamps are Unix milliseconds. `timing` includes arrival at each pending stop, final arrival, driving time, dwell, distance, signed slack and feasibility. Each blocking issue identifies a slot and reason. A new quote supersedes the previous one.

**5. Inspect evidence before deciding.** `POST /drafts/{draft}/arrival` requires the same current version, selected slot and its original signed object. For an active trip, use `POST /trips/{journey}/arrival` with the active revision.

```json
{"journey":"<journey UUID>","target":"end","choice":"<choice object>","question":"Is the elevator working right now?","manual":true}
```

At an eligible known venue a current-operation question can return `{"claims":[],"reason":"current","method":"unknown"}`. A supported claim includes its ID, summary, passage, title, section, URL and checked date. Manual mode performs deterministic lookup. An unknown venue has no transferable claims.

**6. Confirm.** `POST /trips` creates the first trip. `POST /trips/{journey}/confirmations` replaces an existing revision. Both require the **draft** version and the exact unexpired quote.

```json
{"journey":"<journey UUID>","draft":"<draft UUID>","quote":"<quote UUID>","confirmed":true,"saveHistory":false}
```

A 201 for a first trip or 200 for a revision returns the active trip with `id`, `revision`, `plan`, `ids`, `visited`, `phase`, `stoppedAt` and `saveHistory`. Neither the route line nor a history of fixes is part of this object. The client retains the quoted line for display.

## Optional spoken turn

After admission, `POST /voice` with `{"journey":"<UUID>","stage":"review","audio":"<base64 PCM>"}` using the usual write headers. Allowed stages are origin, plan, change, choose, review, revision, blocked and active. Input is mono, 24 kHz, signed 16-bit little endian. A turn has at most 1,152,000 decoded bytes. Oversized bodies return 413. Silence, malformed input, budget exhaustion or incomplete provider replies cannot alter the trip.

A successful response contains a bounded `action`, approved `reply` identifier and `pcm` audio. A planning action may return `words`, `origin` and a short-lived `proof` for `POST /interpret`. A choice may include a one-based `choice`. A confirmation still needs the original trip endpoint, authorization, quote and version. Reusing a dispatched audio key returns 409. The server never accepts client model settings, a tool list or generated text to speak.

## Other resources

| Request | Condition and response |
| --- | --- |
| `GET /health` | Public `ok`, `release` and `validation` fields. Checks database access only. It does not call Maps or OpenAI. |
| `POST /journeys/{journey}/map` | Owned admission, empty JSON object. Returns source and only the restricted SDK configuration when enabled. |
| `POST /drafts/{draft}/origin` | Owned GPS draft, `If-Match` draft version, `{"journey":"<UUID>","fix":{"lat":…,"lng":…}}`. Returns `address` or null once per journey. A failed reverse lookup does not prevent quoting. |
| `DELETE /drafts/{draft}` | Draft version, `{"journey":"<UUID>"}`. Discard the proposal, 204. An initial cancellation closes planning without refund. |
| `GET /trips/{journey}` | Owned, active trip, 200. |
| `POST /trips/{journey}/revisions` | Active revision and draft body with an edit, skip, reroute or refresh reason. Produces a proposal only. |
| `POST /trips/{journey}/progress` | Active revision and `{"event":"arrive"}`, `depart` or `finish`. Arrival and departure increment revision. Finish removes active state, 204. |
| `PATCH /preferences` | `{"saveHistory":true}` changes the guest's default and returns the setting. |
| `GET /history`, `GET /history/{id}` | Up to 50 unexpired owner records, newest first, or a single item. |
| `DELETE /history/{id}`, `DELETE /history` | `{"erase":true}` removes one or all saved records for this guest, 204. |
| `DELETE /me` | `{"erase":true}` erases owner data and clears the cookie, 204. |
| `GET /evaluation`, `GET /evaluation/report` | Protected, read-only measured report and the same data as an attachment. |
| `GET /cleanup` | Separate operator-only bearer credential. Disabled without that credential. Removes expired records and returns 204. |

## Error behavior

A typical conflict response is `{"code":"STALE_REVISION","nextAction":"refresh","retryable":false,"requestId":"<correlation UUID>"}`. The API returns stable codes rather than exception text. A 429 can include `Retry-After` and numeric `after` in seconds.

| Status | Example | Next action |
| --- | --- | --- |
| 400 / 413 / 415 | Bad JSON, oversized payload or wrong media type | Correct the request locally. |
| 401 / 403 | Invalid session, wrong origin or CSRF token | Unlock or recover a valid session through the canonical origin. |
| 404 | Missing, expired or inaccessible resource | Do not assume a different guest can access it. |
| 409 / 412 / 428 | Conflicting key, stale or missing revision | Check the current state before any further mutation. |
| 422 | Invalid stop, unresolved requirement or expired quote | Fix the constraint or request a new quote. |
| 429 | Session, provider or shared quota limit, or a two-minute scope pause | Show the specific limit and any retry delay. During a scope pause use manual addresses. |
| 502 / 503 | Invalid upstream result, busy service or disabled integration | Retain inputs, use manual planning when available or pause. |

Executable examples with complete objects, cookies and current versions are in [API integration tests](../tests/api.test.ts). They use a real isolated PostgreSQL schema and controlled providers.
