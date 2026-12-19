# Sounding · A trip planner for St. John’s

Sounding plans multi-stop drives around St. John’s, Newfoundland. Describe the trip in writing or by voice. Choose places on the map, compare the estimated arrival time with your deadline and approve the route. You can change a stop mid-trip without losing the original plan.

**[Watch the demo](https://syedaaraiz.com/demos/sounding-demo.mp4)** · [Read the case study](https://syedaaraiz.com/work/sounding/) · [Run locally](#run-locally-with-no-service-keys)

Built with React, TypeScript, Express and PostgreSQL. The default local setup uses simulated places and driving times. The full planner adds OpenAI for language and speech, Google Maps for place and route data, and a small collection of source-linked venue facts. External services require your own configuration.

[Architecture and AI](docs/architecture.md) · [REST examples](docs/api.md) · [Database](docs/database.md) · [Privacy and security](docs/security.md) · [Measured results](docs/evaluation.md) · [Verification](docs/verification.md) · [Deployment](docs/deployment.md)

## Try one complete trip

This walkthrough uses [configured providers](#running-with-real-services). For a key-free first run, use the Museum and Mall example in the local setup below.

1. Enter **The Rooms** as the starting point. In **Trip request**, enter “Take me to the mall and stop for gas. Arrive in 90 minutes.”
2. Choose **Plan trip**. Check the matching places and select Avalon Mall if offered. The planner needs the mall first to search along the route. The itinerary should still put fuel before the mall.
3. Review the driving time, time at stops and arrival estimate. Open **Arrival guide** for Avalon Mall. Compare **Nearest elevator?** with **Lift from parkade?** and expand a source. Try **Any spaces free now?** to see where the evidence ends.
4. Choose **Start trip**. While parked, select **Voice → Enable microphone** and say “Add a pharmacy after the gas station, but keep my arrival deadline.” Alternatively, enter the same request under **Change trip**.
5. Select a pharmacy. Compare the new arrival estimate with the original deadline. Choose **Keep current trip** to discard the proposal, or approve a feasible update with **Apply change** or “Confirm change.”

**Cancel trip** is available while choosing places, reviewing a new route or following a trip. Confirm to close the route and stop tracking. A previously saved itinerary stays in **History**. During a proposed amendment, **Keep current trip** discards only the change.

**On a laptop**, choose **Preview drive** to simulate movement along the route. **Start GPS** uses the device’s foreground location. A coarse fix can support route planning while the app waits for better samples before detecting a deviation.

**Without starting a trip**, open **Evaluation** to inspect the measured model comparison and trace a failed lookup through recovery.

## Features and evidence

| Capability | Interaction | Evidence |
| --- | --- | --- |
| Trip planning and revision | Start at The Rooms. Ask “Take me to the mall via a gas station. Arrive in 90 minutes.” Choose Avalon Mall, a fuel stop and confirm. Add a pharmacy after fuel while keeping the deadline. Compare the route and either keep the original or approve the change. | [Contract](server/contract.ts), [transactional confirmation](server/journeys.ts), [browser journeys](tests/browser/journey.spec.ts) |
| Spoken controls | While parked, select **Voice**, enable the mic and interrupt the cue with a trip request. Say “Option one” for a visible place. “Confirm trip” and “Confirm change” have different meanings. Try “do not confirm” first. All decisions have touch controls. | [Realtime exchange](server/realtime.ts), [command policy](server/voice-policy.ts), [browser capture](web/listener.ts), [tests](tests/voice.test.ts) |
| Grounded arrival guidance | At Avalon Mall, ask about a nearby elevator. Ask again from the parkade. Inspect the two sources. Ask if a parking space is available right now. The facility can be documented while occupancy remains unknown. | [Reviewed units](knowledge/sources.ts), [retrieval](server/knowledge.ts), [paired results](evaluation/reports/retrieval.json) |
| Self-checking and evaluation | Open **Evaluation** after unlock. Inspect the matched model runs and a failed lookup followed by a wider search. Opening the report uses no journey or model calls. | [Decision trials](evaluation/reports/benchmark.json), [expected vs actual](evaluation/results.csv), [report boundary](server/evaluation.ts) |
| Recovery and control | Deny location, enter an address, simulate a timed-out model or fail a route in the browser suite. Try a deadline conflict and a rejected amendment. Save one trip with consent, reload and delete it. | [Browser tests](tests/browser/journey.spec.ts), [navigation](domain/navigation.ts), [API tests](tests/api.test.ts) |

**Design and implementation.** Syed Aaraiz Ur Rehman defined the experience and spending limits, chose the scope and four-model comparison, configured provider access, tested the web app and reported failures involving laptop positioning, activity names, pickups and longer journeys. He reviewed the scoring correction and approved the server-mediated speech design. OpenAI Codex wrote and iterated on application code, visual design, experiments, tests and documentation, ran the automated checks and inspected rendered screens. Results distinguish authored regression cases, generated challenges, real provider calls and simulated motion.

### Other useful probes

- From a public landmark, try “Find the nearest hiking spot”. Check the closest returned result, then **View other places**. Activity labels describe a query. Confirm amenities separately.
- Try “Pick up a friend at 9 Bonaventure Avenue, then drive to MUN”. Check the stop order. Spelling suggestions require a choice and a provider result.
- To exercise a loop, visit the University Centre, the nearest Tim Hortons, the Memorial library and Signal Hill, then return to the start. The final leg reuses the original place or device position. Up to eight intermediate visits are intentional.
- After confirming, select **Preview drive** to simulate travel on a laptop. The live route can be real while movement is simulated. GPS is a separate foreground option.

## Run locally with no service keys

Use Node.js 24, npm, Git and Docker Compose v2. The database listens on loopback port 5433. The web and API development ports are 5173 and 4174. On Windows, `npm.cmd` and `npx.cmd` work if PowerShell disallows npm scripts.

```sh
git clone https://github.com/SyedAaraiz0050/sounding-navigation.git
cd sounding-navigation
npm ci --ignore-scripts --no-fund --no-audit
npm run setup:local
docker compose up -d --wait
npm run db:migrate
npm run db:seed
npm run dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). Read the generated local code from `.tmp/local-access.txt` and enter it in the page. Local setup creates ignored files with fresh values and refuses to overwrite an existing installation. Use the exact origin above for cookies and origin checks. To stop, interrupt the dev process and run `docker compose stop`.

If PostgreSQL 17 is already available, use a dedicated development database instead of Compose. Run local setup, then point `DATABASE_URL` and `TEST_DATABASE_URL` in the ignored `.env` at the dedicated loopback database before migrating. The test role needs permission to create and remove isolated schemas. A separate migration URL takes precedence for migration and seeding. Never point a test or migration script at a hosted database.

**Local mode is visibly simulated.** Choose **Addresses**, enter `Museum` and `Mall` and add `Gas` as an intermediate stop. Choose the displayed fixture places, inspect the estimate, then confirm. Try **Preview drive** and decline the proposed route. Search for `Nowhere` to exercise the empty state. Local fixtures have synthetic coordinates, durations and names. No request is made to Google or OpenAI. They cannot demonstrate real venue identity. A user can still inspect the measured evaluation report. Browser tests inject specific model behavior and synthetic audio. Hosted voice requires a current browser with microphone support and explicit permission.

## Run the checks

Run these from a second terminal after setup. The test harness starts its own local listener. The Chromium download is needed only once.

```sh
npm run check
npm run lint
npm test
npm run evaluate
npm run build
npx playwright install chromium
npm run test:e2e
npm run package:vercel
npm run verify:package
```

For immediate feedback use `npm run test:watch`. The negative control `npm run evaluate -- --negative-control` deliberately reverses a stop order and **must exit nonzero**. Follow it with `npm run evaluate`. See [verification](docs/verification.md) for coverage and what must still be checked with a real device. The [CI workflow](.github/workflows/verify.yml) has a repository funding guard. A skipped job supplies no evidence of a pass.

## What the model comparison found

The [frozen comparison](evaluation/protocol.md) has 30 distinct decision states and three repeats per model. The table uses the [corrected matched set](evaluation/reports/benchmark.json). One ambiguous street-versus-venue label was replaced across all four models with 12 new calls. The other 348 real generation results are unchanged. The [original run](evaluation/reports/benchmark-v2.0.json), [correction method](evaluation/correction.md) and [sensitivity analysis](evaluation/reports/sensitivity.json) remain available. Decision timing includes token counting and model generation. Separate screening, speech and map calls are outside this measurement.

| Model | Correct / scheduled | Tool choices | Required clarifications | p95 decision time | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| GPT-6 Luna | 70/90 | 63/78 | 27/27 | 1,750 ms | 0.00531 |
| GPT-6.1 Terra | 90/90 | 78/78 | 27/27 | 2,828 ms | 0.05263 |
| **GPT-6.2 Sol** | **90/90** | **78/78** | **27/27** | **2,742 ms** | **0.27545** |
| GPT-6.3 Astra | 87/90 | 78/78 | 27/27 | 4,244 ms | 1.08033 |

**Why Sol?** The uncorrected safety filter left only Luna eligible because the flawed case penalized the stronger models. Both the corrected comparison and the 29 unaffected cases select Sol. Sol and Terra tied for task correctness. The declared tie-break favoured Sol by 86 ms at p95 in the corrected sample. Terra cost less. Repeats are correlated, and observed cache usage differed. These data cannot establish an inherent speed advantage. See [evaluation](docs/evaluation.md) for failures, limitations and the earlier four-stop experiment. A [separate 40-case regression](evaluation/reports/intents-eeb16908d52d.json) exercises the scope gate and planning path up to place search. No paid run is needed to inspect the evidence.

## Running with real services

[Configuration](.env.example) defaults to a local-only test environment. [Deployment](docs/deployment.md) explains the switches and release procedure.

- **Server and storage** use Node 24, Express 5 and PostgreSQL with separate migration and runtime privileges. The authenticated browser uses same-origin JSON REST. The server requires `APP_ORIGIN`, `DATABASE_URL`, `SESSION_SECRET` and a SHA-256 digest of a high-entropy access code in `ACCESS_CODE_SHA256`.
- **Google Maps** provides Geocoding v4, Places (New), Compute Routes and the Maps JavaScript SDK. A distinct website-restricted SDK key is mandatory. A server credential must never be reused in browser configuration. Verify the no-billing evaluation project, terms, allowed APIs and exact domain first. If the project cannot supply the separate credential, leave starts disabled. See [Demo Key features](https://developers.google.com/maps/demo-key) and [restrictions](https://cloud.google.com/terms/maps-platform/demo-project-terms).
- **OpenAI** provides structured screening, trip proposals and evidence selection through Responses. Optional speech uses a bounded server-side Realtime connection. No browser variable carries a privileged credential. Map access supports manual planning even when AI is paused.
- **Hosted demo defaults** is 50 new journeys total, at most 20 per rolling 24 hours, with separate provider, session and cost limits. Submitting an intentional new trip consumes a start even if it is later cancelled. A clarification, amendment or reroute reuses the same admission. Reopening the app does not reset the limits.

## Boundaries and credits

The demonstration covers St. John’s and nearby communities. Arrival estimates include editable dwell assumptions. Foreground tracking needs a visible page and permission. Coarse location is sufficient to preview a route. Weak samples cannot prove a deviation. Driving estimates, live parking occupancy and current venue accessibility cannot be guaranteed. Use the app while stationary or as a passenger. The AI voice handles trip controls. Turn-by-turn audio is outside this demo. Read the [search limitations](docs/local-search.md) and [street-name license](docs/street-names.md).

The opening overview is original cartography derived from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under ODbL using a [Geofabrik extract](https://download.geofabrik.de/north-america/canada/newfoundland-and-labrador.html). It is separate from the provider map. [Inter](https://rsms.me/inter/) is served locally through Fontsource. Icons use [Lucide](https://lucide.dev/license). The [venue catalog](knowledge/sources.ts) credits the original venue operators and links each fact to its source. The app includes [privacy](docs/security.md) and in-product terms.

## License and attribution

Original code is available under the [MIT License](LICENSE). See [attribution and data sources](NOTICE.md) for the map, street names, audio, venue information and libraries. This repository starts with a clean source snapshot. Historical experiment identifiers in the reports refer to the original runs.
