-- Start, up to eight intermediate visits, and an endpoint. Existing positions stay valid.
alter table stops drop constraint stops_position_check,
  add constraint stops_position_check check (position between 0 and 9);
-- A keyed binding allows a later return route without storing the original device fix.
alter table quotes add column return_seal varchar(43);
alter table trips add column return_seal varchar(43);
