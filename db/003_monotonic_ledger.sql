-- Application updates cannot reset an already consumed admission or settlement.
create function preserve_admission() returns trigger
language plpgsql as $body$
begin
 if new.scope <> old.scope or new.used < old.used then
   raise exception 'The admission counter cannot move backwards';
 end if;
 return new;
end
$body$;
create trigger admission_increases before update on admission_budget
for each row execute function preserve_admission();

create function preserve_settled() returns trigger
language plpgsql as $body$
begin
 if new.bucket <> old.bucket or new.cap <> old.cap or new.settled < old.settled then
   raise exception 'A budget cap and prior settlements are fixed';
 end if;
 return new;
end
$body$;
create trigger spending_increases before update on budgets
for each row execute function preserve_settled();

create function settle_once() returns trigger
language plpgsql as $body$
begin
 if old.actual is not null or new.actual is null
    or row(old.key,old.bucket,old.model,old.bound,old.created)
    is distinct from row(new.key,new.bucket,new.model,new.bound,new.created) then
   raise exception 'A reservation can be settled exactly once';
 end if;
 return new;
end
$body$;
create trigger immutable_reservation before update on reservations
for each row execute function settle_once();

create index quota_expiry on quota_windows(happened);
create index receipt_expiry on mutation_receipts(expires);
create index receipt_journey on mutation_receipts(owner, (result->>'journey')) where result is not null;
