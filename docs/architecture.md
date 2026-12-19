# Architecture and AI design

A route can be wrong even when every field parses. Sounding therefore checks three different things. Did the interpretation preserve the request? Did a provider substantiate the places and driving legs? Did the user approve this exact version while it was feasible?

## One request through the system

```mermaid
flowchart LR
  subgraph Client["Guest device"]
    Browser["React planner and manual editor"]
    GPS["Foreground location or labelled replay"]
    Audio["Opt-in microphone and audio playback"]
    Audio <--> Browser
    Map["Interactive map or local fixture scene"]
    GPS --> Browser
    Browser --> Map
  end
  subgraph Origin["One HTTPS origin · Node 24 and Express 5"]
    Gate["Session, CSRF, limits, ownership"]
    Scope["Local guards, Sol scope decision and cooldown"]
    Talk["Voice policy and exact reply check"]
    Plan["Structured plan or category, then validation"]
    Quote["Selection seals, route and time checks"]
    Docs["Venue filter and claim checks"]
    Commit["Confirm revision"]
    Report["Read-only measured results"]
    Gate --> Scope
    Gate --> Talk
    Talk <--> Scope
    Scope --> Plan
    Gate --> Quote
    Gate --> Docs
    Gate --> Commit
    Gate --> Report
  end
  subgraph Data["PostgreSQL"]
    State["Journeys, drafts, quotes, stops and opt-in history"]
    Budget["Persistent limits and reservations"]
    Sources["Reviewed passages"]
  end
  subgraph External["External systems · validate responses"]
    Model["OpenAI Responses"]
    RealTime["OpenAI Realtime"]
    Roads["Google Places, Geocoding and Routes"]
    SDK["Maps JavaScript"]
  end
  Browser <-->|"same-origin JSON"| Gate
  Talk <-->|"one audio turn, one tool and approved line"| RealTime
  Talk --> Budget
  Scope <-->|"closed decision"| Model
  Scope --> Budget
  Plan <-->|"proposal only"| Model
  Plan --> Budget
  Plan --> State
  Quote <-->|"fixed endpoints"| Roads
  Quote --> Budget
  Quote --> State
  Docs --> Sources
  Docs -->|"eligible ID selection"| Model
  Commit --> State
  Map -->|"restricted browser key only"| SDK
```

The diagram describes the provider-enabled path. If browser credentials are unavailable, live starts are disabled. Local fixture mode requires a loopback origin and local database. The test harness can replace map and model adapters independently. The read-only report imports versioned artifacts. It has no model client, map client or access to personal histories.

## Trip lifecycle

1. A guest unlocks a device-specific session. Opening the planner or inspecting evidence consumes no journey. A valid deliberate submission obtains a persistent admission. The shared counter, rolling windows and admission result are committed before service dispatch.
2. **Describe trip** supplies the request, a flag for origin presence and, for changes, the prior ordered slot types and whether a deadline exists. GPS and provider coordinates are unnecessary for this inference. **Addresses** goes straight to the validated draft path.
3. Validate all function arguments. Resolve named pickups and proximity stops in visit order. An along-route category needs the destination first to define the search corridor. A nearest branch uses the preceding stop. A loop retains its original start as the endpoint. On a simple nearest outing, the closest returned place can be previewed before approval. The user can see alternatives or explicitly widen. Distance is straight-line among returned candidates. Actual travel time depends on the road network.
4. The server returns up to three choices per lookup. Each carries an integrity seal scoped to owner, journey, stop and selected data. A choice changes the draft version. A changed query invalidates its old authority. Manually entered coordinates cannot masquerade as verified businesses.
5. Request driving legs in the chosen order. Check shape, range, continuity and plausibility. Calculate time locally, label unresolved requirements and offer an edit or recalculation. A quote expires in five minutes. A replacement quote invalidates its predecessor.
6. At confirmation, lock the owner and journey, compare draft version, active base and quote, recheck deadline and issues, then replace ordered stops, update consenting history and store the idempotent result in the same transaction. A stale or rejected amendment leaves the previous trip intact.
7. During a trip, location changes produce a local progress estimate. A sustained departure proposes a route through the remaining stops. Arrival and departure are deliberate events. Finishing removes the active journey. Opt-in history can survive until owner expiry or deletion.

See the [REST contract](api.md), [data model](database.md) and [trust boundary](security.md).

## Constrained proposals

The [adapter](../server/openai.ts) calls the OpenAI Responses API. [The contract](../server/contract.ts) owns both prompts, schemas, version and digest. The approved planner is `gpt-6.2-sol`. Version `trip-2.0` binds the instructions, strict trip function and strict evidence format through SHA-256. A changed contract disables live AI until it has been reviewed and its approved fingerprint updated. A typed `Agent` interface permits distinct scripted providers in tests.

A [local filter](../server/abuse.ts) handles clear violations, including mixed requests, before any model work. For other typed descriptions, a [tool-free Sol decision](../server/screen.ts) chooses allow, discover, clarify or reject. Its 64-token ceiling prevents open-ended replies. A [separate category schema](../server/discovery.ts) accepts only a literal span and short search term for a single activity, with a 160-token ceiling. A request with time constraints, multiple visits or an amendment still needs the full contract. Ordered [visit checks](../server/visit-evidence.ts) verify pickup and activity references against selected spans. The destination alone cannot silently replace a requested intermediate stop.

The first unrelated request redirects, the second warns and the third pauses AI for two minutes. A shared session counter covers speech and typing. Conventional address entry remains available. This policy bounds abuse even if semantic classification misses an input. It cannot guarantee perfect classification. The language model has no general-purpose answer channel.

| Setting | Behavior |
| --- | --- |
| Generation | Standard service, low reasoning, default short cache, one forced function call for a plan, parallel tool calls disabled. No hosted tools or conversation thread. |
| Payload | Up to 800 characters of request text. Count serialized model input and reject above 4,000 tokens. Limit billed output, including reasoning, to 700 tokens. |
| Privacy | Response storage off. No raw GPS trail, provider results or arbitrary retrieved web pages in the planner input. |
| Timing | Screen at most 3.6 seconds within an 8.5 second proposal deadline. Evidence selection gets 4.3 seconds. A 9.75 second browser watchdog exposes the manual editor. Only an explicit retry asks for a new proposal. |
| Retries | SDK retries disabled. No speculative model fan-out. Each map read has a 3.1-second attempt deadline. One transient unavailability retry with 120–240 ms jitter per tool group. No automatic retry for a 429, malformed route, timeout or explicitly rejected operation. |

The model never executes one of the tools directly. It returns this **illustrative** `propose_trip_v1` argument object for a request such as “Take me to Avalon Mall via gas”. All fields are required, including nullable fields.

```json
{
  "intent": "plan",
  "destination": "Avalon Mall",
  "stops": [
    { "slot": "s1", "after": "start", "kind": "fuel", "phrase": "gas", "minutes": null }
  ],
  "requirements": [],
  "deadline": null,
  "request": ["geocode_place", "search_nearby_places", "estimate_stop_duration", "compute_route"],
  "clarify": null
}
```

Validate literal spans in the user's input, the required read set, category words, unique intermediate slots, declared order, requirement target and strength. A requirement includes a slot, `parking` or `quiet`, `preferred` or `required` and an original phrase. A model cannot create a new place ID, supply a duration for a road or remove an existing deadline. A description may elicit a focused clarification or a refusal. Text such as “the mall” is never sufficient to auto-commit a destination.

| Operation | Inputs and authority | Outcome or recovery |
| --- | --- | --- |
| `geocode_place` | Server selects an address geocoder or place search based on typed query and supported region. | Verified choices or an editable empty state. Exclude approximate address matches. |
| `search_nearby_places` | Valid category, resolved anchor, search corridor or user-approved wider bias. | In-region results deduplicated by ID. Preserve the unresolved stop on failure. |
| `estimate_stop_duration` | Domain code uses user minutes or category defaults within 0–180 minutes. | Default fuel 5 minutes, pharmacy or coffee 10, other stops 0. Expose the assumption for editing. |
| `compute_route` | Two to ten ordered, validated endpoints and stops. Preserve waypoint order. | One leg per adjacent pair, durations in milliseconds, distances in metres and verified polylines, or an actionable error. |
| `lookup_arrival` | Selected place, question and reviewed local sources. | Approved claims with URL and checked date, or an explicit reason to abstain. |
| Save or revise a trip | Available only to the authenticated confirmation handler with the current draft, quote and user approval. | A transaction returns a committed trip or refuses a stale, impossible or unsupported write. The model has no save function. |

### Why a pickup differs from a search along the way

“Pick up a friend at City Hall, then go to MUN” names a visit. The [visit validator](../server/visit-evidence.ts) checks that the pickup survives interpretation. The user resolves City Hall before the university. In “stop for gas on the way to MUN”, the fuel stop has no named address. The planner resolves MUN first to establish a route corridor, then searches for fuel. Both drives have the same shape, with one intermediate visit before the destination.

For “nearest Tims” the relevant reference point is the preceding stop. The search ranks returned branches by straight-line distance. Routing then measures the selected drive. A brand match, a nearby point and the shortest possible drive are three distinct claims. See [local search](local-search.md) and [address correction](street-names.md).

### Time and movement

[Time arithmetic](../domain/trip.ts) uses `America/St_Johns` and absolute instants. Resolve a relative deadline once. Check local spring gaps and repeated hours. At equality “by” permits arrival and “before” fails. Sum remaining leg durations and planned dwell, subtracting elapsed time at the current stop once. With 8 driving minutes and 25 dwell minutes against a 20-minute deadline, the deterministic fixture is 13 minutes late. An alternative requires a new route and approval.

The [tracker](../domain/navigation.ts) projects a fresh, accurate fix onto the current leg within a bounded search window. It rejects stale, jumping and poor-accuracy samples. Three deviations over at least eight seconds outside the greater of 45 m and twice the reported accuracy can trigger a proposal. A 30-second cooldown limits repetition. An ordinary refresh needs 250 m and 90 seconds. Local progress uses the fraction of the current polyline remaining, an approximation when speed varies. Only a provider result replaces the route estimate. The labelled replay supplies simulated fixes through the same tracker.

Planning can start from a coarse estimate. An optional reverse geocode labels a nearby address after admission. It cannot move the fix or alter route authority. With **Start GPS** active, a foreground watch keeps seeking better samples. The [tracker](../domain/navigation.ts) excludes fixes older than 15 seconds or with reported uncertainty above 50 m from automatic progress. An approximate position never establishes arrival or an off-route event. Numbered route pins follow road geometry after a quote. See [local names and road access](local-search.md) and the [street spelling policy](street-names.md).

## Interruptible voice

Audio is a control surface for the same versioned trip. Opt-in capture uses an [AudioWorklet](../web/microphone.js), 24 kHz mono signed PCM and [local activity detection](../web/speech.ts). A short lead-in preserves consonants. Roughly a second of quiet finishes a turn. Commands reaching the 24-second cap are discarded. The user can interrupt playback, stop voice, or complete every action with touch. Hiding the tab, disconnecting the microphone, inactivity or the session timer ends capture.

The [server exchange](../server/realtime.ts) uses OpenAI `gpt-realtime-2.1-mini`, minimal reasoning, Marin and at most 384 output tokens per response. One WebSocket handles one utterance. First it forces a single `trip_control` call with action, words, origin and option. The [policy](../server/voice-policy.ts) checks the current stage and exact confirmation words. Planning utterances also pass through the semantic scope gate. A short-lived authenticated proof can reuse that exact classification for the same owner, journey, text and edit mode. It cannot approve a trip.

The sole second response can speak an approved line. Playback waits for transcript agreement. A mismatch leaves the trip alone. Fixed stage cues come from a self-hosted, AI-generated audio file. No map data enters speech synthesis. The browser cancels an outdated command if the draft, screen, consent, choice or quote changes. Interruption before confirmation playback finishes cancels that confirmation. The server independently checks quote expiry and revision. Spoken changes still need a fresh quote and a separate approval.

This turn-based design trades latency and naturalness for bounded cost, cancellation and an auditable reply vocabulary. Context is the active trip, draft and stage. There is no unbounded conversation memory. A user should review places while parked. The feature cannot supply spoken turn-by-turn navigation or safely substitute for attention to the road.

## Answering a narrower question

Each of the [15 curated units](../knowledge/sources.ts) identifies a venue, topic, qualifier, facility, source, checked date and validity window. [Retrieval](../server/knowledge.ts) binds to an exact venue, filters by topic and qualifier, and compares the stored passage, digest and associated fields with the reviewed version. The first ranking is PostgreSQL English full text. A wrong venue, conflict, expiry or missing evidence must withhold a claim. Static accessible parking evidence cannot establish vacancy.

The server considers the first three eligible units. A single supported unit can be displayed directly. For multiple candidates the AI selector receives only the normalized topic, reviewed summaries and passages. Its strict output is `{decision, claimIds, reasonCode}`. The ID list must be unique and a subset of the supplied set. The renderer uses the original claim text and link. An invalid choice withholds the answer. An unavailable selector can fall back to the independently checked summaries. A user can ask a different question without any lookup at an arbitrary URL.

An optional hybrid path uses 1,536-dimensional `text-embedding-3-small` vectors, exact cosine or pgvector ranking and reciprocal rank fusion. The [comparison](evaluation.md) found no improvement on this small, narrowly filtered set. Only two queries were rerankable. The application therefore omits live embeddings. A larger collection and independent queries would justify retesting.

## Self-checks and observability

Validate model output, provider shape, evidence IDs and transaction preconditions separately. [Allow-listed events](../server/telemetry.ts) record stage, outcome, attempt, latency and available model metadata. A fixed, authenticated [report](../server/evaluation.ts) recalculates the winner from recorded rows and checks schedule coverage. It exposes no production request log or run control. The corrected matched set gave Sol 90/90, a 2,742 ms decision p95 and USD 0.275448 for those 90 decisions. This excludes screening, voice and maps. See [all results and failures](evaluation.md).

## Extension points and limits

| Further work | Boundary and proof required |
| --- | --- |
| Multi-objective optimization | Generate a bounded candidate set at quote time. Filter provable hard requirements, compare time and detour trade-offs and check small examples exhaustively. Current ordering is deliberate. |
| Voice field tests | Measure different accents, real microphones and echo conditions with consent. Retain the explicit change boundary. |
| Personalization | Extend opt-in preferences with per-field consent, provenance, expiry and editable overrides. Test full deletion and exclude inferred sensitive traits. |
| ETA uncertainty | Add a calibrated interval around route estimates using time-stamped observations. Evaluate held-out coverage and width against a simple baseline. |
| Disruptions | Ingest timestamped events with affected geometry, source and freshness. Requote both routes, label simulations and preserve approval. |
| Scene input | Strip photo metadata, extract tentative facts in isolation, expire the image and request confirmation. Official road rules and verified provider facts take priority. |
| Dedicated security evaluation | Keep the implemented controls. Add a separately versioned adversarial corpus, service identity isolation and independent abuse testing before making wider security claims. |

This prototype covers one region, a small evidence catalog and visible-page movement. It cannot establish present traffic, café noise, elevator operation or the availability of a parking space.
