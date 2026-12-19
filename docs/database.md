# PostgreSQL model and transaction rules

The authoritative schema is in [001 core](../db/001_core.sql), [002 optional vector support](../db/002_vector.sql), [003 ledger protections](../db/003_monotonic_ledger.sql) and [004 longer routes](../db/004_longer_routes.sql). [Migration code](../server/db.ts) serializes initialization and compares normalized SHA-256 hashes. An already-applied file whose hash changes stops the migration. Add a new migration to evolve the schema. A confirmed trip can have positions 0 through 9. A GPS-origin loop uses a keyed seal in the quote and trip to validate its original point later without storing raw coordinates.

```mermaid
erDiagram
  USERS ||--|| SESSIONS : owns
  USERS ||--o| PREFERENCES : sets
  USERS ||--o{ JOURNEYS : starts
  USERS ||--o{ MUTATION_RECEIPTS : deduplicates
  USERS ||--o{ HISTORY : retains
  JOURNEYS ||--o| DRAFTS : proposes
  DRAFTS ||--o| QUOTES : prices
  JOURNEYS ||--o| TRIPS : confirms
  TRIPS ||--|{ STOPS : orders
  JOURNEYS o|--o| HISTORY : detaches
  VENUES ||--o{ PASSAGES : supports
  VENUES ||--o{ VENUE_REFS : identifies
  BUDGETS ||--o{ RESERVATIONS : accounts
  RESERVATIONS ||--o| TRIALS : funds
```

## What each table means

| Table | Key, contents and purpose |
| --- | --- |
| `users`, `sessions` | A random owner UUID and one unique session digest. Both expire. No email or named account. |
| `preferences` | One optional row per owner for saving history by default. A user can change consent. |
| `journeys` | A new admission, creator, timestamps and lifetime. Ending the active journey can remove it while leaving saved history. |
| `drafts` | One versioned, expiring proposal per journey. JSON contains the validated plan and selected place references. Base 0 denotes the first plan, a positive base refers to the active version. |
| `quotes` | One expiring quote per draft. A fresh UUID, draft version, total remaining duration and blocking issues. Persist no route line. |
| `trips` | Primary key is also the journey key. Revision, phase, visited count, arrival deadline, strictness, consent and dwell start. |
| `stops` | Unique by position and by slot within a trip. User-entered query, type, optional place reference, minutes and parking/quiet requirements. No precise device location history. |
| `history` | An owner-scoped opt-in itinerary. The journey reference becomes null after the active journey ends. The history endpoint returns the saved stop labels. |
| `mutation_receipts` | Owner plus idempotency UUID. A keyed request fingerprint and optional response or a dispatch marker. A cleared result cannot make an old key reusable. |
| `venues`, `venue_refs`, `passages` | Canonical venue identity, optional verified external ID binding and reviewed passage records with provenance, validity and full-text document. Embeddings are optional. |
| `evaluation_events` | Typed stages, results, timing, attempt and optional usage/model metadata. No join to guest identities. |
| `admission_budget`, `quota_windows`, `circuits` | Lifetime counters by scope, rolling events or temporary leases and health/cooldown by upstream service. The lifetime counter is monotonic. |
| `budgets`, `reservations` | Integer nanodollars. Each category and its aggregate have a cap, held and settled amounts. A reservation has a unique dispatch key, model, maximum and nullable actual amount. A settled row cannot be settled again with another amount. |
| `trials` | Unique run, model, case and repetition, linked to one reservation. Only the experiment process needs this table. |
| `migrations` | File name and SHA-256 digest for migration integrity. |

## Transaction boundaries

**Two browsers, one slot.** A short transaction obtains the shared advisory lock and checks admission, daily capacity, account and network windows and remaining service capacity. One concurrent caller increments the row and creates a journey. The second sees the committed count. No upstream work can begin on a failed admission. Erasing an owner does not decrease that row.

**Two versions of a route.** An outbound call runs outside the database transaction. Before storing its quote, the application locks and rechecks the draft and the base trip. Confirmation locks the owner, journey and relevant records, validates the current quote, and commits the active stops, history and success receipt together. A stale version is a 412, not last-writer-wins.

**Spend under concurrency.** Acquire budget rows in a fixed order, check both limits, insert a unique reservation and reserve the upper bound in one commit. After a complete usage report, atomically replace the hold with its calculated amount. An uncertain request stays held. No retries with a fresh key to escape an unknown outcome. See [accounting tests](../tests/guard.test.ts).

**Expiry.** Access checks enforce expiry separately from physical cleanup. Cleanup removes expired records on successful login and through an operator-only endpoint if configured. Foreign keys cascade private records on owner deletion. See [retention](security.md).

## Provisioning

For development use the [local guide](../README.md#run-locally-with-no-service-keys). `npm run db:migrate` creates the tables and `npm run db:seed` imports reviewed units, retiring removed records. Both prefer `MIGRATION_DATABASE_URL` if present. Local tests isolate each schema and require a loopback database.

For hosted operation use a dedicated database, an administrator for migrations and a separate login with the grants in [ops/runtime.sql](../ops/runtime.sql). The example assumes database `neondb` and login `sounding_app` with no inherited administrative privileges. The app must never receive the owner's URL. Verify the application role can read passages, create a session and settle a reservation but cannot update cap columns, delete lifetime counters, write passages or read trials. The role has broad operational access to guest tables. Application ownership checks are still required. PostgreSQL row-level tenant isolation is a possible further hardening step.
