# Configuration and deployment

The web client and API share one origin. Use only a dedicated demonstration project and a least-privilege database login. Keep all external functions disabled until their prerequisites have been verified. The stable deployment is an evaluation environment. It is not licensed or tested as a production navigation service.

## Environment

[.env.example](../.env.example) lists the keys. Never copy a development environment file into a cloud project. Avoid `VITE_` for secrets. Use a secret store and narrow the environment target to the intended host. Disable generated previews for live provider use.

| Variable | Value and purpose |
| --- | --- |
| `APP_ORIGIN` | Exact canonical origin without a trailing slash. HTTPS for hosted use. |
| `SESSION_SECRET` | Independent cryptographically random value of at least 32 characters. Used for keyed session, network and choice digests. |
| `ACCESS_CODE_SHA256` | Lowercase 64-character SHA-256 hex of a separate high-entropy reviewer code. Send the code privately, never as a query parameter. |
| `DATABASE_URL` | Hosted Neon pooled connection as `sounding_app` to `neondb` with `sslmode=verify-full&channel_binding=require`. Only this database URL belongs on the host. |
| `MIGRATION_DATABASE_URL` | Optional direct connection for a separate operator running migrations and seeding. Never needed by the hosted function. |
| `POSTGRES_PASSWORD`, `TEST_DATABASE_URL` | Local setup and loopback testing only. |
| `LOCAL_FIXTURES` | Set to true only for a local deterministic UI. Live local use requires false. The deployment handler never requests fixture injection. |
| `ENABLE_STARTS` | Server admission switch. False prevents new journeys. Existing operations have additional gates. |
| `REVIEW_END` | ISO UTC evaluation end. The application enforces the earlier of this instant and its built-in ceiling. |
| `GOOGLE_MAPS_SERVER_KEY` | Privileged REST-only credential. Keep in server secret storage. |
| `GOOGLE_MAPS_BROWSER_KEY`, `GOOGLE_MAP_ID` | A different Maps JavaScript-only, website-restricted browser credential and an eligible map identifier. The browser key is visible to a user who loads the SDK. |
| `MAPS_ENABLED`, `MAPS_DEMO_VERIFIED`, `MAPS_BROWSER_RESTRICTED` | All three must be true. The last two record independent operator checks of no-billing status and browser scope. Software cannot inspect provider console restrictions. |
| `MAPS_WINDOW_RESERVE` | Optional JSON containing an absolute UTC `until` and nonnegative integer `places`, `routes`, `geocode` and `browser` counts for recent use elsewhere on the same project. This margin reduces available capacity until expiry, with no fabricated database events. |
| `OPENAI_API_KEY`, `OPENAI_PROJECT_ID`, `OPENAI_ORG_ID` | Server-only project credential, expected project ID, and optional organization ID. The adapter checks the returned project. |
| `AI_ENABLED`, `PLANNER_MODEL` | Enable AI only for the selected `gpt-6.2-sol` configuration. Otherwise the address path remains available when maps work. |
| `DISABLE_VOICE` | Local example sets `true`. Set to `false` for reviewed Realtime use with the active AI path and speech sublimit. Set back to `true` to disable speech alone. Requires Web Audio and browser permission. |
| `APPROVED_PROMPT_HASH`, `RATE_CARD` | Must match the current reviewed contract and bounded prices. See the offline manifest and [rate implementation](../server/money.ts). |
| `GRANT_CAP_NANO` | Positive authorized limit in integer billionths of a US dollar. Default zero keeps metered work disabled. A larger value cannot override database caps. |
| `CRON_SECRET` | Optional independent operator bearer secret for expired-row cleanup. Without it the maintenance route rejects calls. Do not expose it to the client. |

## Releasing one tested artifact

1. Provision and verify [the database](database.md). Run owner migrations and seeding once, then test the restricted role. Keep the same cost and admission records on every redeploy.
2. Run all [local checks](verification.md). Build `npm run package:vercel`, then `npm run verify:package` with a local test database. The latter exercises real login, report authorization and health against an isolated schema.
3. Use the directory named by `.tmp/deployment/latest` inside `.tmp/deployment/`. Inspect it before sending it anywhere. It should contain only `server.js`, `public/`, `package.json`, `package-lock.json` and `vercel.json`. The [packager](../scripts/package.ts) builds an ESM server and stages the Vite assets before Vercel's Express static collection. Do not upload the repository root or parent workspace.
4. Configure a dedicated Express project with Node 24 and the canonical HTTPS origin. Configure the production-only secrets and keep the three operational switches for admissions, maps and AI false. Link only the clean staged directory to the intended existing project. Use the Vercel CLI in that directory to deploy the reviewed artifact. The staged project uses a locked install, ignores package scripts and syntax-checks the bundled handler.
5. Verify `/`, `/terms`, `/privacy` and `/api/v1/health` with no host session. An anonymous evaluation request must return 401. Unlock using the distinct review code, inspect the report, check capacity and erase the guest. No provider call or trip admission is needed for these checks.
6. Only activate after independently verifying Google evaluation eligibility, separate credential scope, supported domain, available provider windows, grant coverage, current rates and the prompt fingerprint. Account for any out-of-band provider use in the same rolling windows. Keep the ledger authoritative across deployments. Never copy real guest data between environments. There is no automatic paid fallback.
7. Verify a real trip, map attribution, manual fallback, confirmation and mobile location behavior on the exact origin. If a dependency fails, preserve the gate and evidence view, disable affected services, and retain the current ledger.

### Live verification before handoff

Use `npm run package:vercel -- --validate-live` from a clean revision for a temporary verification build. Confirm `validation: true` in `/api/v1/health` and the visible release-check banner before planning. This selects the development **start** counter at build time. It has no client-controlled override. External calls still require valid restricted credentials and count against the shared PostgreSQL map windows, session throttles and hosted AI budget. Use public landmarks, delete the test session, and reconcile usage before publishing.

Run the ordinary packaging command again for review. Check its exact source revision, `validation: false`, the absence of the operator banner and the actual reviewer capacity. Never erase test usage or carry a verification build into the review. Use `MAPS_WINDOW_RESERVE` if a separate machine or direct API test used the same Google project within the preceding 24 hours. Set its expiry conservatively to at least 24 hours after the last such call. A malformed value fails closed.

## Reading the capacity display

The [admission check](../server/quota.ts) runs again at submission. The session response is a snapshot. An available shared start can still be blocked by a shorter window or a provider limit.

| Limit | How to interpret it |
| --- | --- |
| `capacity.left` and `capacity.today` | Lifetime starts remaining in the selected pool and starts remaining over a rolling 24 hours. The daily window does not reset at midnight. |
| Guest and network | Both modes allow two starts per guest in ten minutes and eight per network in one hour. There is no per-guest daily start cap. Each mode uses its own shared allowance of 20 starts per rolling 24 hours and 50 total. People on shared Wi-Fi can affect each other. |
| `capacity.providerWait` | A positive value indicates a map service cooldown or low capacity. Admission needs at least three normal Places requests, three Routes requests, one geocode and one browser authorization available. The next expiry may free only part of the required capacity. |
| Existing journey | Editing a draft, approving a change or recalculating a route uses the same start. Each provider call still counts. Cancellation and guest deletion do not replenish a start. |

For an HTTP 429, respect the returned wait interval. An AI-only pause leaves the address editor available. A map service pause can also prevent manual routing. The authenticated **Evaluation** view reads bundled results without a journey.

## Quotas, risk and rollback

One review pool permits 50 lifetime starts and at most 20 over 24 hours. The app caps normal provider work at 75 calls per API in the rolling window, with up to 15 additional recovery calls for eligible active work. The browser SDK has an independent upstream limit. A local admission cannot guarantee remaining browser capacity. The no-billing [Google Demo Key](https://developers.google.com/maps/demo-key) is limited to its listed APIs and evaluation use. If separate restrictions cannot be set without a paid upgrade, leave the real map disabled.

The AI call allowance is eight per journey including screening. One fresh text request normally uses two calls. A speech planning turn can reuse its exact signed classification. Speech also has an independent limit of 20 turns per journey, 10 per session per minute, 40 per session per day and 64 per network per hour. The [call ledger](../server/money.ts) reserves at most USD 0.017 per Sol call and USD 0.0661504 per speech turn. The speech allowance is a sublimit. If either the parent budget or the sublimit is full, no more calls of that type can begin. Unknown costs retain their full reservation. Recheck model pricing and expiry before re-enabling. Switches take effect on redeployment. Prior deployments must remain inaccessible to untrusted users.

For the English speech path the API key needs permission for Realtime. The browser connects only to the site. Keep the server credential out of start, map and audio responses. Check the access gate, media permission policy and playback on the final domain. The static stage audio and local capture worklet are part of the reviewed asset bundle.

For a rollback, select a known compatible build with the same configuration constraints and persistent database. Do not rerun initialization, remove the admission row, release uncertain holds or roll back the ledger. Test the anonymous and authenticated boundaries again. After review, end admissions, remove unused provider access and arrange final deletion of expired records according to the operator's retention policy.

References include [Express on Vercel](https://vercel.com/docs/frameworks/backend/express), [environment secret handling](https://vercel.com/docs/environment-variables/sensitive-environment-variables), [Neon pooling](https://neon.com/docs/connect/connection-pooling) and [Google key security](https://developers.google.com/maps/api-security-best-practices).
