\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------------------
-- When a listing became buyable.
--
-- `created_at` is when the row appeared; this is when a customer could first
-- buy from it. Approving a draft produces a listing priced at zero and
-- switched off, and publishing is the separate step that makes it sellable,
-- so the two dates are routinely weeks apart.
--
-- The trigger exists because three callers publish today - the publish run,
-- the CSV importer and the archive toggle - and a stamp written at one of
-- them is missing from the others. What that failure looks like is a column
-- that is simply emptier than it should be, with nothing anywhere saying so,
-- which is why each of those paths is asserted separately rather than once
-- through whichever is convenient.
-- ---------------------------------------------------------------------------

set role postgres;

-- ------------------------------------------------- the publish run's path
insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic)
values ('f0000000-0000-4000-8000-000000000001', 'gl-1', 'gl-one.example', 'GL One', 'draft', 40, 100);

select 'a draft is not live yet: ' || (
  (select went_live_at is null from public.websites where id = 'f0000000-0000-4000-8000-000000000001')
);

update public.websites set status = 'active'
where id = 'f0000000-0000-4000-8000-000000000001';

select 'publishing it stamps the date: ' || (
  (select went_live_at is not null from public.websites where id = 'f0000000-0000-4000-8000-000000000001')
);

/*
  First time only. A site archived and restored is the same listing coming
  back, not new inventory - and a date that moved would quietly rewrite how
  long we have carried it.
*/
update public.websites set went_live_at = timestamptz '2026-01-05 10:00:00+00'
where id = 'f0000000-0000-4000-8000-000000000001';
update public.websites set status = 'archived'
where id = 'f0000000-0000-4000-8000-000000000001';
update public.websites set status = 'active'
where id = 'f0000000-0000-4000-8000-000000000001';

select 'restoring it keeps the first date: ' || (
  (select went_live_at from public.websites where id = 'f0000000-0000-4000-8000-000000000001')
  = timestamptz '2026-01-05 10:00:00+00'
);

-- Paused is still ours and still listed; it is not a new arrival either.
update public.websites set status = 'paused'
where id = 'f0000000-0000-4000-8000-000000000001';
update public.websites set status = 'active'
where id = 'f0000000-0000-4000-8000-000000000001';
select 'and so does unpausing: ' || (
  (select went_live_at from public.websites where id = 'f0000000-0000-4000-8000-000000000001')
  = timestamptz '2026-01-05 10:00:00+00'
);

/*
  The importer's path: inserted straight to active, never a draft. `old` is
  null on an insert, so a comparison written with `<>` instead of `is
  distinct from` yields null, takes the else branch and leaves every
  imported listing unstamped - which is most of the inventory.
*/
insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic)
values ('f0000000-0000-4000-8000-000000000002', 'gl-2', 'gl-two.example', 'GL Two', 'active', 40, 100);

select 'a listing imported straight to active is stamped: ' || (
  (select went_live_at is not null from public.websites where id = 'f0000000-0000-4000-8000-000000000002')
);

-- A draft inserted as a draft is not live, which is the other half of that.
insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic)
values ('f0000000-0000-4000-8000-000000000003', 'gl-3', 'gl-three.example', 'GL Three', 'draft', 40, 100);
select 'a draft inserted as a draft is not: ' || (
  (select went_live_at is null from public.websites where id = 'f0000000-0000-4000-8000-000000000003')
);

/*
  A date somebody supplies is kept. The backfill for any listing whose real
  go-live date is known from outside has to be able to write it, and a
  trigger that overwrote it would make that impossible.
*/
insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic, went_live_at)
values ('f0000000-0000-4000-8000-000000000004', 'gl-4', 'gl-four.example', 'GL Four', 'active', 40, 100,
        timestamptz '2025-07-01 08:00:00+00');
select 'a supplied date is not overwritten: ' || (
  (select went_live_at from public.websites where id = 'f0000000-0000-4000-8000-000000000004')
  = timestamptz '2025-07-01 08:00:00+00'
);

-- It is the same table, so the same policy. Admin-only, like the arrival date.
reset role;
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select 'a customer cannot read when a listing went live: ' || (
  not exists (select 1 from public.websites where id = 'f0000000-0000-4000-8000-000000000002')
);
reset role;
reset request.jwt.claim.sub;

set role postgres;
delete from public.websites where id::text like 'f0000000-%';
reset role;
