\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------------------
-- The date a listing arrived, and who may read it.
--
-- `websites.created_at` has always existed; what was missing was showing it.
-- The request was for it to be admin-only, and it already is - but nothing
-- said so in a form that could fail. The neighbouring checks in 01_reads
-- print a count, which is useful to read and cannot be wrong: "customer sees
-- websites: 4" passes exactly as loudly as "0". So the claim the feature
-- rests on is asserted here instead, as true or false.
--
-- Two doors, because there are two. `websites` carries one policy and it is
-- `is_admin()`. `marketplace_listings` is the view the marketplace reads and
-- it carries `created_at` - a view runs as its owner by default, which would
-- hand every column to anybody with the publishable key, so the thing that
-- makes this safe is that it is `security_invoker` and inherits the policy
-- above. Both are checked, because either one changing would open it and
-- neither change announces itself.
-- ---------------------------------------------------------------------------

set role postgres;

insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic, created_at)
values ('e0000000-0000-4000-8000-000000000001', 'wa-1', 'wa-one.example', 'WA One', 'active', 40, 5000,
        timestamptz '2026-03-04 09:00:00+00');

-- The column holds what it was given, which is the whole feature.
select 'the arrival date is stored: ' || (
  (select created_at from public.websites where id = 'e0000000-0000-4000-8000-000000000001')
  = timestamptz '2026-03-04 09:00:00+00'
);

reset role;

-- --------------------------------------------------------------- as anon
set role anon;
select 'anon cannot read the table: ' || (
  not exists (select 1 from public.websites where id = 'e0000000-0000-4000-8000-000000000001')
);
select 'nor the view the marketplace reads: ' || (
  not exists (select 1 from public.marketplace_listings where id = 'e0000000-0000-4000-8000-000000000001')
);
reset role;

-- ------------------------------------------------- as a signed-in customer
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
/*
  The one that matters for the request. A customer has an account and a
  session, and is exactly who "only admins can see it" is about.
*/
select 'a signed-in customer cannot read the table: ' || (
  not exists (select 1 from public.websites where id = 'e0000000-0000-4000-8000-000000000001')
);
select 'nor the view: ' || (
  not exists (select 1 from public.marketplace_listings where id = 'e0000000-0000-4000-8000-000000000001')
);
reset role;
reset request.jwt.claim.sub;

-- -------------------------------------------------------------- as service
/*
  And the half that keeps the marketplace working. Since 0090 the inventory
  is read on the service role, so a policy tight enough to hide the date from
  a customer must not also hide the listing from the application reading on
  their behalf.
*/
set role service_role;
select 'our server still reads the listing: ' || (
  exists (select 1 from public.marketplace_listings where id = 'e0000000-0000-4000-8000-000000000001')
);
reset role;

set role postgres;
delete from public.websites where id = 'e0000000-0000-4000-8000-000000000001';
reset role;
