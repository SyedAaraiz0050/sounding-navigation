# Evaluation and model selection

**GPT-6.2 Sol** and **GPT-6.1 Terra** achieved 90/90 on the corrected decision set. Sol’s p95 was 86 ms lower and Terra’s measured cost was about one fifth of Sol’s. The predeclared latency tie-break selected Sol. Treat that margin as a sample result. It does not establish a general speed advantage.

## Inspect the evidence

| Artifact | What it measures | What was controlled |
| --- | --- | --- |
| [Offline results](../evaluation/results.csv) · [JSON](../evaluation/reports/regression.json) | Expected and actual behavior, timings and pass/fail for 27 deterministic checks. | Local PostgreSQL, simulated providers, no service charge. |
| [Corrected matched calls](../evaluation/reports/benchmark.json) · [cases](../evaluation/cases.ts) · [replacement](../evaluation/correction.ts) | 360 decisions, including 348 unchanged observations and 12 replacements. | Tool states, clock, prompts, schema and scoring were frozen. No live map or trip start. |
| [Original](../evaluation/reports/benchmark-v2.0.json) · [sensitivity](../evaluation/reports/sensitivity.json) | Effect of a mistaken expected place type on ranks. | The original scores and failures are intact. |
| [Fresh combinations](../evaluation/reports/challenge-v2.json) | Ten generated post-freeze combinations and first responses from Sol. | Templates and oracle written in advance. No independent human authorship claimed. |
| [Planning regression](../evaluation/reports/intents-eeb16908d52d.json) | 40 checks of filtering, screening, classification and task interpretation. | Local fixtures, real Sol calls when allowed. No Google lookups. |
| [Retrieval comparison](../evaluation/reports/retrieval.json) | 23 authored questions over 15 reviewed units with real PostgreSQL ranking. | Synthetic venue bindings, fixed relevance sets and as-of time. One shared live query embedding for rerankable questions. |
| [Browser journeys](../tests/browser/journey.spec.ts) | UI behavior in Chromium with real API transactions. | Controlled model, place, location and route behavior. |
| [Server probe](../scripts/live-check.ts) | Real OpenAI, Google REST, local PostgreSQL and Express through a public-landmark journey. | A scripted visitor and clock-independent checks. No test of the browser SDK, field GPS or general coverage. |

The application's **Evaluation** view reads bundled artifacts through an authenticated endpoint. Its offline drill-down shows an empty candidate lookup, explicit approval to widen and a new result. The approval and map service in that example are simulated. Reading the page does not reproduce a billable request.

## Matched trial design

This release includes the actual experiment reports, protocol and scoring code. Historical Git hashes identify the source used at measurement time and predate the standalone public repository. The reported runs have not been repeated for publication.

Two separate experiments cover the first four-stop contract and its successor. The [original experiment](../evaluation/reports/benchmark-v1.2.json) used source revision a0267803bf. Success counts were Luna 81, Terra 90, Sol 90, Astra 89 of 90 each. Sol won at 2,456 ms p95. The second experiment has a different contract and four changed cases. Scores across the two studies are descriptive.

For the eight-stop contract, source revision 9c99d58fb4 fixes the [protocol](../evaluation/protocol.md), strict tool and selection rule. The schedule pairs each of 30 synthetic decisions across four models and repeats it in three shuffled blocks. Dispatch is serial. The 90 observations per model are correlated. The trial scored one proposal or evidence choice at a time. Separate screening, activity discovery, speech and final provider outcomes are evaluated outside this table.

### Scoring defect and sensitivity

In the first pass of trip-2.0, case `c1` expected “River Street” to be a venue. The label was ambiguous and a stop category mismatch could be recorded as unsafe even when treating a street as an address was reasonable. The initial report contains aggregate failure reasons. A [separate diagnostic](../evaluation/reports/river-street-diagnostic.json) found that Terra, Sol and Astra produced ordered plans with an address on a later call. That cannot recover the exact original responses. The original report remains unchanged.

source revision 2642959f61 fixes the [correction](../evaluation/correction.md), replacement phrase “Riverside Aquarium” and more specific grading before twelve new calls. The audit covered the other 29 cases and found no matching label defect. The [correction code](../evaluation/correction.ts) verifies the original artifact and keeps 348 observations. The deployment rule requires agreement with the winner when the disputed row is removed entirely.

| Decision set | Luna | Terra | Sol | Astra | Eligible winner |
| --- | ---: | ---: | ---: | ---: | --- |
| Original trip-2.0 | 70/90 | 87/90 | 87/90 | 84/90 | Luna, the only model passing the original safety filter |
| Leave out `c1` | 70/87 | 87/87 | 87/87 | 84/87 | Sol, p95 2,481 ms vs Terra 2,727 ms |
| Replace `c1` with `c1r` | 70/90 | 90/90 | 90/90 | 87/90 | Sol, p95 2,742 ms vs Terra 2,828 ms |

### Corrected outcomes

| Model | Misses | Correct tools | Required questions | Invalid | p50 / p95 ms | Inference p95 ms | Input / output tokens | USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | 20/90 | 63/78 | 27/27 | 10 | 1,101 / 1,750 | 1,477 | 104,061 / 5,764 | 0.005309015 |
| Terra | 0/90 | 78/78 | 27/27 | 0 | 1,889 / 2,828 | 2,528 | 104,061 / 6,565 | 0.052634450 |
| Sol | 0/90 | 78/78 | 27/27 | 0 | 1,610 / 2,742 | 2,305 | 106,749 / 6,195 | 0.275448000 |
| Astra | 3/90 | 78/78 | 27/27 | 3 | 2,211 / 4,244 | 3,870 | 104,061 / 6,196 | 1.080328000 |

All 360 corrected observations have usage. There were zero generation timeouts and zero unsafe grades in this set. A token-count timeout interrupted the original run before dispatch. It resumed at unused keys. Tool choices and required-question counts have their own denominators. Luna missed several intents, ordered-stop oracles and tool sets. The deterministic validator rejected Astra’s `o4` response on each repeat despite matching the expected tool set. The response can be syntactically valid and still bind a constraint incorrectly.

Nearest-rank latency begins before input token counting and includes reservation and generation. Inference latency measures the generation request only. Estimated cost uses [observed token counts and rates](../server/money.ts). Luna and Terra each had 89,214 cache-read tokens, compared with zero on Sol and Astra. A different traffic pattern can change observed cost. The corrected set reuses previous observations. Counting **distinct** benchmark generations across both versions and the replacement gives 360 + 360 + 12 = 732, estimated at USD 2.723263475. This excludes development and hosted traffic.

## Supplemental evidence

**Post-freeze cases.** The [first challenge](../evaluation/reports/challenge-v1.2.json) passed 10/10 at USD 0.025174. A [separate challenge](../evaluation/reports/challenge-v2.json) using the revised contract passed 10/10 at USD 0.029710. Each uses fresh combinations sampled from [authored templates](../evaluation/challenges.ts). Neither measures independent human performance.

**Scope and intent.** The [authored probes](../scripts/check-intents.ts) passed 40/40. The report’s ten-file source digest matches commit `6784a56aa5deb20f0cb3215721f352240f889a80`. Subsequent route, UI and recovery changes have separate browser checks. Six ended locally. The other 34 used the closed Sol classifier. Fourteen proceeded to proposal generation, ten to discovery. Total 58 calls and USD 0.095034. These cases include adversarial travel-framed questions, ambiguous names, activities, pickups and spelling variants. This is regression evidence from development. A passing query can still miss a provider listing. The hosted campus test demonstrated that distinction.

**Hosted limitations.** Two real requests on the hosted service hit the 8.5 second planner deadline within a few seconds of each other. Both retained conservative reservations. The loop and amendment had already passed screening. Later attempts produced valid quotes. A failure and a successful repeat are separate observations. No zero-failure claim for the deployed system follows from the matched comparison.

**Retrieval.** Both lexical and hybrid selection reached 23/23 exact outcomes, 19/19 expected units retrieved, 19/19 supported returned units and 7/7 required full or partial abstentions. A claim plus a withheld occupancy answer counts in both categories. Only two questions admitted reranking. The two same-topic cases shared one query embedding. The local experiment used exact cosine. No added benefit was observed, so the application keeps lexical retrieval with optional model selection over several eligible claims. See [the experiment](../scripts/compare-retrieval.ts).

**Public-landmark integration.** Google REST returned accepted identities for all three curated venues. A separate server journey used The Rooms, Avalon Mall and a fuel selection. On the initial parking question for The Rooms only one of two expected IDs appeared. Adding the reviewed summary alongside the passage restored both. A fresh server run on 18 December observed the following timings in milliseconds. These are single samples taken locally, with actual provider requests, not a hosted latency distribution.

| Operation | Observed result | ms |
| --- | --- | ---: |
| First proposal | Validated draft | 2,499 |
| Resolve start, destination and fuel | Selected from returned choices | 440 / 354 / 641 |
| Quote then confirm | Two road legs and a committed trip | 171 / 11 |
| Mall elevator, parkade, parking | Context-specific facts and occupancy withheld | 11 / 6 / 7 |
| The Rooms parking | Both front and side evidence IDs | 1,831 |
| Amendment and pharmacy | Accepted position after fuel | 2,071 / 649 |
| Requote, read original, approve | Three road legs, original preserved until confirmation | 161 / 5 / 8 |
| Finish, read history, delete, read, erase owner | Consent and deletion path completed | 7 / 3 / 3 / 2 / 4 |

No raw map payload, fresh GPS coordinate or private user input is included. Requesting a traffic-aware route does not prove live traffic coverage. The benchmark predates the stronger target checks and selector context change. Its scores remain attached to the original commit.

## Reproducing the checks

After [local setup](../README.md), `npm run benchmark -- --manifest` prints the schedule digest, count and worst-case reservation without calling a service. `npm run evaluate` reproduces deterministic outcomes with new timings. `npm run evaluate -- --negative-control` reverses one result and must fail R02. The observed control scored 26/27 and the unmodified check scored 27/27. Publishing a new local result uses `npm run evaluate -- --publish` from a known clean commit. Preserve the old commit in Git.

In three observed runs of the timed browser check, the manual form became usable in 9,130 ms, 9,173 ms and 9,138 ms. The test retains original input, checks one admission and verifies no duplicate AI dispatch. Ten consecutive runs of the main browser journey passed against synthetic providers. See [verification](verification.md) for limits. The live experiment and provider probes are separately guarded operator tools. They are unnecessary for local review or CI.
