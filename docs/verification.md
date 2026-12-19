# Verification matrix

Run from a clean checkout using the [setup instructions](../README.md). A local browser pass uses PostgreSQL and real DOM interactions with synthetic providers. A server integration check exercises the actual upstream services without the map canvas. A device check needs a physical phone. These are different claims.

## Commands and evidence

| Command | Scope |
| --- | --- |
| `npm run check` and `npm run lint` | Strict TypeScript, including tests, and lint. |
| `npm test` | Unit, contract, safety, map adapter and transactional tests. The database groups require a loopback `TEST_DATABASE_URL`. Inspect the counts for skipped tests. |
| `npm run test:watch -- --watch` | Force the local regression test run on source, schema, UI, script, config and evaluation-code changes. |
| `npm run evaluate` | Deterministic expected/actual scenario comparison with an isolated database. |
| `npm run evaluate -- --negative-control` | Expected failure of R02 under a deliberately reversed order. The control is never written to the release report. |
| `npm run benchmark -- --manifest` | Recompute the frozen schedule ID, size, first block and price ceiling without dispatch. |
| `npm run build` then `npm run test:e2e` | Chromium, responsive views, controlled outages, recovery, revisions, history and movement replay. Requires Playwright Chromium. |
| `npm run test:e2e -- --grep "typed proposal" --repeat-each=10` | Repeat the primary browser journey ten times using separate schemas. |
| `npm run package:vercel` and `npm run verify:package` | Check static assets, Node ESM import, PostgreSQL, login and report authorization on the staged application. |

The [workflow](../.github/workflows/verify.yml) targets pushes, pull requests and manual runs with no provider credentials. The repository variable `CI_FREE_APPROVED` must be set to `true` by an operator who has verified included capacity and zero paid overage. The evidence below comes from local runs.

## Product and acceptance paths

| Path | Expected behavior | Observed evidence |
| --- | --- | --- |
| Ambiguous mall plus gas | No auto-commit. Ask for the destination or show verified candidates. | R01, [contract](../tests/contract.test.ts), [browser](../tests/browser/journey.spec.ts). Live search returned multiple choices. |
| Fuel, pharmacy and coffee with a 20-minute deadline | Include dwell and explain infeasibility. A proposal needs a new quote. | R02–R04. The controlled case had 8 minutes driving plus 25 minutes stopped, a 13-minute deficit. Separate UI conflict test checks alternatives. |
| Pharmacy after fuel | Preserve deadline and original until a new confirmation. | Browser rejection and reapplication, [API transactions](../tests/api.test.ts) and [live server check](evaluation.md). |
| Malicious place or passage | Never invoke a supplied URL or action. Withhold unsupported claims. | [Provider](../tests/provider.test.ts) and [retrieval](../tests/retrieval.test.ts) tests, R07 and R08. |
| Failed or slow service | Retain inputs, show manual controls within ten seconds for AI, preserve prior plan. | R09 plus deliberately stalled model in the browser and failed route tests. See [observed recovery times](evaluation.md). |
| Position denied or revoked | Conventional start remains usable. Stop device tracking without destroying the trip. | R10 and controlled permissions in Chromium. Physical phone check remains separate. |
| Position change | Ignore noisy fixes, detect persistent deviation, re-quote remaining legs and allow rejection. | R11, [tracker tests](../tests/navigation.test.ts) and explicitly labelled replay. |
| Missing places | No imaginary result. Offer a bounded wider search. | R12 and browser flow through an empty result and consent. |
| Venue support | Bind exact venue and facility. Show the right lift, withhold occupancy and cross-venue claims. | R13 onward, [paired retrieval results](../evaluation/reports/retrieval.json) and real server selection. |
| History and deletion | Save only on consent, reload, delete an entry and erase owner records. | Browser and API tests with database assertions. Live scripted guest also erased. |
| Inspect the model evidence | Unauthorized visitor receives 401. Unlock and inspect results without consuming a trip or contacting providers. | [Report endpoint](../server/evaluation.ts), API and 360/1440 px browser tests. |
| Spoken amendment | Handle interruption, reject a bare yes or negative, keep prior timing, require distinct approval and release the microphone. | [Command, audio, cost and endpoint tests](../tests/voice.test.ts) and [mixed voice and touch journeys](../tests/browser/journey.spec.ts). |
| Re-describe a draft | A new request replaces only the current version, retains one start and invalidates old quote evidence. | [Stale tab and proof checks](../tests/voice.test.ts), nearest outing then a club in Chromium. |
| Nearby activity | Normalize a paraphrase, return signed candidates and preview a nearest request. Avoid implying every possible match is known. | [40 scope and planning checks](../evaluation/reports/intents-eeb16908d52d.json), [place flow](../tests/browser/journey.spec.ts). |
| Ordered visits and return | Preserve explicit pickups, brands and a return to the original start. Reject overflow before acting. | [Visit tests](../tests/visit-intent.test.ts), [eight-stop route and re-quote](../tests/long-trips.test.ts). |
| Misspelled address or campus name | Preserve civic number, seek a selected result and respect specific campus names. | [Street tests](../tests/address.test.ts), [local search](../tests/local-places.test.ts). |

The principal walkthroughs are ambiguity and active-trip amendment. The deadline, injected content and outage cases supply independent checks. Saved-history preferences are limited. Replay demonstrates a controlled route deviation. It supplies no evidence of a real road closure.

## Reliability and limits

| Risk | Test or check |
| --- | --- |
| Invalid JSON, forged origin, missing CSRF, oversized body, wrong session or network spoofing | [API guards](../tests/api.test.ts) |
| Reused key, concurrent confirmations, stale revision or altered selection | [API guards](../tests/api.test.ts) |
| Timezone gap, repeated hour, equality, malformed leg or invalid duration | [Trip arithmetic](../tests/time.test.ts) and [provider](../tests/provider.test.ts) |
| Unknown citation, poisoned source, expiry or conflicting metadata | [Evidence integrity](../tests/retrieval.test.ts) |
| Wrong target, dropped hard requirement, impossible order or street number misread as time | [Context guards](../tests/context-checks.test.ts) |
| Final admission race, 21st daily admission, recovery reserve, concurrent spend and migrations | [Database guards](../tests/guard.test.ts) |
| Duplicate provider key, timeout after dispatch, inaccessible budget, persistent cooldown or privacy canary | [Dispatch boundary](../tests/boundary.test.ts) |
| Privileged SDK key or hosted owner connection | [Map gate](../tests/map-access.test.ts), [database boundary](../tests/runtime.test.ts) |
| Unintended release of a past result | [Experiment identity](../tests/benchmark.test.ts) and [release report](../server/evaluation.ts) |
| Response lost after admission, AI dispatch or confirmation | [Browser recovery](../tests/browser/journey.spec.ts) plus [concurrent writes and expired receipts](../tests/consistency.test.ts). Verify one start, one active revision and no replay of expired content. |
| Upstream 429, duplicate work, bounded retries and embedding outage | [Real quota and database tests with upstream substitutes](../tests/resilience.test.ts) |
| Narrow layout and keyboard | Chromium at 360, 390, 1366 and 1440 pixels. Automated accessibility assertions cover selected states. They do not establish full WCAG conformance. |

## How to interpret the evidence

| Question | Evidence and limit |
| --- | --- |
| Did the model preserve the request? | The [matched comparison](evaluation.md) scores structured decisions. A correct proposal can still lead to a poor provider match. |
| Did the route visit the intended places? | The hosted campus loop was checked against University Centre, Tim Hortons, Queen Elizabeth II Library, Avalon Mall, Signal Hill and a return to the original start. Six legs alone would have missed a wrong library. |
| Did a spoken change preserve the deadline? | The hosted amendment compared the numeric deadline and strictness before the edit, in the proposal and after approval. The arrival estimate was free to change. |
| Did a real device follow the route? | The hosted location check used an emulated public point. Replay injects movement into the tracker. Physical GPS movement and microphone quality remain unverified. |

## Observed environment and open checks

On 18 December 2026 in St. John’s, local Windows, Node 24 and PostgreSQL 17 supported strict type checks, lint, 113 tests and 27/27 offline scenario checks. The expanded browser suite uses a real browser and database with controlled maps, speech input and model responses. A separately packaged Express handler passed static asset, login and access-boundary checks. A timed browser check measured 9,138 ms to conventional entry, including timeout and fallback.

The hosted origin rendered Google Maps, pins, attribution and routes under its website-restricted SDK key. A separate origin failed the restriction check. A real Google and Sol journey with an emulated public location and 2.1 km reported accuracy showed an approximate address and permitted route review. A typed public address typo required confirmation, then produced a two-leg drive to a university. A corrected five-visit loop returned six drive legs. The reference venue and selected driving point can differ.

The browser speech harness used generated speech and a synthetic MediaStream. It exercised a real AudioWorklet, Realtime via the server, explicit spoken confirmation and an amendment through revision 2. The spoken pharmacy change was placed after fuel. The server's deadline timestamp and strictness matched the approved original. Another run declined a negative confirmation and applied the next explicit approval. Two hosted planner timeouts are noted in [evaluation](evaluation.md). Hardware microphone quality, actual GPS movement, road testing and generalization to independent speakers remain open. Only test while stationary with permission.
