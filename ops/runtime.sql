-- Owner operation on a dedicated migrated database. The login must start
-- without admin or owner membership. Provision a separate password out of band.
grant connect on database neondb to sounding_app;
grant usage on schema public to sounding_app;
grant select, insert, update, delete on users, sessions, preferences, journeys, trips, stops, drafts, quotes, history, mutation_receipts, quota_windows, circuits to sounding_app;
grant select on venues, venue_refs, passages, admission_budget, budgets, reservations to sounding_app;
grant insert, select, delete on evaluation_events to sounding_app;
grant update (used) on admission_budget to sounding_app;
grant update (held, settled) on budgets to sounding_app;
grant insert, update (actual) on reservations to sounding_app;
