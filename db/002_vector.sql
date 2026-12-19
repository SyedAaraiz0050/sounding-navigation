-- Optional exact cosine search. Portable real[] storage also works on stock PostgreSQL.
do $$begin
 if exists (select 1 from pg_available_extensions where name = 'vector') then
    create extension if not exists vector with schema public;
 end if;
end$$;
