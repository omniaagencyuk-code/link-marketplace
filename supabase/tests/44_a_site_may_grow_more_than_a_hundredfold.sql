\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------------------
-- A growth figure the column can actually hold.
--
-- `traffic_change_pct` was numeric(5,1), which stops at a hundredfold
-- increase. `trendChange` has no ceiling - it divides by the first reading in
-- the trend - so a site that went from 20 visits to 50,000 produced 249,900.0
-- and Postgres refused the row.
--
-- The refusal is the part worth asserting against, because of what it took
-- with it: the update carries domain rating, traffic, referring domains,
-- keywords and the audience split, and one column that would not fit threw
-- away all of them. Forty-three listings a night, fetched from Ahrefs and
-- paid for, then dropped - and left unstamped, so they came back and failed
-- again the next night, for ever.
--
-- ## Why the attempt is wrapped
--
-- Written the obvious way - a bare `update` and then a `select` - a column
-- that is too narrow raises instead of returning false, psql abandons the
-- rest of the file, and the run reports every remaining assertion as simply
-- absent. Putting the old width back scored "0 failed" with two assertions
-- quietly missing, which is a test that passes against the bug it exists
-- for. The attempt is made inside a handler so a refusal prints false, which
-- is the rule this suite is written to: passing prints true, and failing has
-- to print something.
-- ---------------------------------------------------------------------------

set role postgres;

insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic)
values ('d0000000-0000-4000-8000-000000000001', 'tc-1', 'tc-one.example', 'TC One', 'active', 40, 50000);

create or replace function pg_temp.stores_change(p_value numeric)
returns boolean
language plpgsql
as $$
begin
  update public.websites
     set traffic_change_pct = p_value
   where id = 'd0000000-0000-4000-8000-000000000001';

  -- Stored, and stored as itself: a width that rounded would pass a test
  -- that only asked whether the write succeeded.
  return (
    select traffic_change_pct = p_value
    from public.websites
    where id = 'd0000000-0000-4000-8000-000000000001'
  );
exception
  when others then
    return false;
end;
$$;

-- The case that was failing every night: 20 visits to 50,000.
select 'a hundredfold increase and more is stored: ' || pg_temp.stores_change(249900.0);

-- One visit to a hundred million, which is past anything real and is the
-- bound the width was chosen for.
select 'and so is an absurd one: ' || pg_temp.stores_change(9999999999.9);

-- A fall is negative and has to survive it too.
select 'a fall is kept as a fall: ' || pg_temp.stores_change(-99.9);

/*
  And the ordinary figure still keeps its one decimal place. A wider column
  that rounded 12.5 to 13 would be a different silent loss in the same place
  - the trend on every card.
*/
select 'and an ordinary one keeps its decimal: ' || pg_temp.stores_change(12.5);

delete from public.websites where id = 'd0000000-0000-4000-8000-000000000001';
reset role;
