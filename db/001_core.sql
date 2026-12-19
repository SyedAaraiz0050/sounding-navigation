-- No provider responses, address lookups, GPS or polyline history.
create table users(id uuid primary key default gen_random_uuid(), expires timestamptz not null);
create table sessions(
 id uuid primary key default gen_random_uuid(), owner uuid not null unique references users on delete cascade,
 digest text not null unique, expires timestamptz not null);
create table preferences(owner uuid primary key references users on delete cascade,
 save_history boolean not null default false, updated timestamptz not null default now());
create table journeys(
 id uuid primary key default gen_random_uuid(), owner uuid not null references users on delete cascade,
 created timestamptz not null default now(), expires timestamptz not null, ended boolean not null default false);
create index journeys_owner on journeys(owner);
create table trips(
 id uuid primary key references journeys on delete cascade, revision int not null check(revision>0),
 started timestamptz not null default now(), expires timestamptz not null,
 phase text not null check(phase in ('active','stopped','ended')), visited int not null default 0 check(visited>=0),
 deadline bigint, strict boolean not null, save_history boolean not null, stopped_at timestamptz);
create table stops(
 trip uuid not null references trips on delete cascade, position smallint not null check(position between 0 and 5),
 slot text not null, kind text not null, place_id text, user_query text not null, minutes smallint not null check(minutes between 0 and 180),
 parking text not null, quiet text not null, primary key(trip,position), unique(trip,slot));
create table drafts(
 id uuid primary key default gen_random_uuid(), journey uuid unique not null references journeys on delete cascade,
 base int not null, version int not null default 1, plan jsonb not null, expires timestamptz not null);
create table quotes(
 id uuid primary key default gen_random_uuid(), draft uuid not null unique references drafts on delete cascade,
 version int not null, expires timestamptz not null, duration_ms bigint not null check(duration_ms>=0), issues jsonb not null);
create table history(id uuid primary key default gen_random_uuid(), owner uuid not null references users on delete cascade,
 journey uuid unique references journeys on delete set null, saved timestamptz not null default now(), expires timestamptz not null, itinerary jsonb not null);
create index history_owner on history(owner,saved desc);
create table mutation_receipts(
 owner uuid not null references users on delete cascade, key text not null, fingerprint text not null,
 status int, result jsonb, expires timestamptz not null default now()+interval '24 hours',primary key(owner,key));
create table evaluation_events(
 id uuid primary key default gen_random_uuid(), created timestamptz not null default now(), stage varchar(48) not null,
 outcome varchar(48) not null, elapsed_ms int not null check(elapsed_ms>=0), attempt int not null default 1,
 model varchar(64), prompt_hash varchar(64), tokens jsonb, cost_nano bigint);
create table venues(key text primary key, name text not null, address text not null);
create table venue_refs(place_id text primary key, venue text not null references venues);
create table passages(
 id text primary key, venue text not null references venues, facility text not null,
 topic text not null, qualifier text not null, summary text not null, passage text not null,
 source_url text not null, source_title text not null, section text not null, checked_at date not null,
 valid_until date not null, content_hash text not null, reviewer text not null, status text not null,
 search_document tsvector generated always as(to_tsvector('english',topic||' '||facility||' '||qualifier||' '||summary||' '||passage)) stored,
 embedding_model text, embedding real[], check(valid_until>checked_at));
-- All counters survive identity erasure. Production and development use different admission pools.
create table admission_budget(scope text primary key, used int not null default 0 check(used between 0 and 50));
insert into admission_budget(scope) values ('review'),('development');
create table quota_windows(
 id uuid primary key default gen_random_uuid(), kind text not null, scope text not null,
 happened timestamptz not null default now(), until_time timestamptz);
create index quota_lookup on quota_windows(kind,scope,happened);
create table circuits(service text primary key, failures int not null default 0, retry_at timestamptz);
create table budgets(
 bucket text primary key, cap bigint not null check(cap>0),
 held bigint not null default 0, settled bigint not null default 0,
 check(held>=0 and settled>=0 and held+settled<=cap));
insert into budgets(bucket,cap) values('all',50000000000),('benchmark',10000000000),('development',10000000000),('hosted',30000000000);
create table reservations(
 key text primary key, bucket text not null references budgets, model text not null,
 bound bigint not null check(bound>0), actual bigint, created timestamptz not null default now(),
 check(actual is null or actual between 0 and bound));
create table trials(
 run text not null, model text not null, case_id text not null, repeat int not null,
 reserved_key text unique not null references reservations, started timestamptz not null default now(),
 outcome jsonb, primary key(run,model,case_id,repeat));
