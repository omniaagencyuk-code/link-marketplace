\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------------------
-- Backing off a domain Ahrefs has no data for.
--
-- The failure this exists for was invisible because it looked like noise: the
-- nightly run reported 46 to 70 failures every night for ten nights while the
-- refreshed count swung from 4 to 3,953. One cohort, retried for ever, at
-- around 40 Ahrefs units each.
--
-- What is asserted here is the schedule itself and both of its edges - that a
-- single miss still retries tomorrow, so a transient API failure costs
-- nothing, and that a domain which has never missed is never held back. A
-- backoff that caught the second case would quietly stop refreshing the whole
-- inventory, which is a worse failure than the one being fixed and would not
-- announce itself either.
-- ---------------------------------------------------------------------------

set role postgres;

-- The schedule, asked directly rather than inferred from which rows return.
select 'one miss waits a day: ' || (public.ahrefs_backoff_days(1) = 1);
select 'two waits two: ' || (public.ahrefs_backoff_days(2) = 2);
select 'three waits four: ' || (public.ahrefs_backoff_days(3) = 4);
select 'four waits eight: ' || (public.ahrefs_backoff_days(4) = 8);
select 'five waits sixteen: ' || (public.ahrefs_backoff_days(5) = 16);
-- Capped, or a tenth miss would be 512 days and the listing would never be
-- measured again.
select 'six is capped at thirty: ' || (public.ahrefs_backoff_days(6) = 30);
select 'and so is twenty: ' || (public.ahrefs_backoff_days(20) = 30);
-- No misses is no wait, which is what keeps every ordinary domain unaffected.
select 'no misses, no wait: ' || (public.ahrefs_backoff_days(0) = 0);
select 'and a null is no wait: ' || (public.ahrefs_backoff_days(null) = 0);

insert into public.websites (id, slug, domain, title, status, domain_rating, organic_traffic,
                             ahrefs_tier, last_ahrefs_refresh_at, ahrefs_misses, ahrefs_last_miss_at)
values
  -- Never refreshed, never missed. The ordinary overdue domain.
  ('c0000000-0000-4000-8000-000000000001', 'bo-1', 'bo-one.example', 'BO One', 'active', 40, 1000,
   3, null, 0, null),
  -- Missed once, an hour ago. One miss waits a day, so it is still held.
  ('c0000000-0000-4000-8000-000000000002', 'bo-2', 'bo-two.example', 'BO Two', 'active', 40, 1000,
   3, null, 1, timezone('utc', now()) - interval '1 hour'),
  -- Missed once, two days ago. The day has passed, so it is due again.
  ('c0000000-0000-4000-8000-000000000003', 'bo-3', 'bo-three.example', 'BO Three', 'active', 40, 1000,
   3, null, 1, timezone('utc', now()) - interval '2 days'),
  -- The stuck cohort: six misses, last one ten days ago. Thirty-day window.
  ('c0000000-0000-4000-8000-000000000004', 'bo-4', 'bo-four.example', 'BO Four', 'active', 40, 1000,
   3, null, 6, timezone('utc', now()) - interval '10 days'),
  -- Same, but the thirty days are up.
  ('c0000000-0000-4000-8000-000000000005', 'bo-5', 'bo-five.example', 'BO Five', 'active', 40, 1000,
   3, null, 6, timezone('utc', now()) - interval '31 days'),
  -- Archived, which no clause here should resurrect.
  ('c0000000-0000-4000-8000-000000000006', 'bo-6', 'bo-six.example', 'BO Six', 'archived', 40, 1000,
   3, null, 2, timezone('utc', now()) - interval '99 days'),
  /*
    The two rows that should not exist, and the reason the guard is written
    as two clauses rather than one.

    A counter without a date, and a date without a counter. Neither is
    reachable through `refresh-service.ts` - a miss writes both and a success
    clears both - but a half-applied backfill or a hand-edited row produces
    one, and the question is which way the guard fails when it meets one.
    Both must stay refreshable: holding a domain back on a contradiction is
    how an inventory quietly stops being measured.

    They also keep the two clauses honest. Without these rows either clause
    could be deleted and every assertion above would still pass, because for
    an ordinary never-missed domain they say the same thing.
  */
  ('c0000000-0000-4000-8000-000000000007', 'bo-7', 'bo-seven.example', 'BO Seven', 'active', 40, 1000,
   3, null, 4, null),
  ('c0000000-0000-4000-8000-000000000008', 'bo-8', 'bo-eight.example', 'BO Eight', 'active', 40, 1000,
   3, null, 0, timezone('utc', now()) - interval '1 hour');

/*
  A limit far above anything the suite can hold.

  At 1,000 - the number the nightly job uses - the seed's own due domains
  filled the page and every row below was absent for the dull reason rather
  than the interesting one. Three assertions failed saying "not due" about
  domains that were simply off the end of the list, which is the shape of a
  passing test that proves nothing, read backwards.
*/
create temporary view bo_due as
  select id from public.ahrefs_due_domains(1000000, null::smallint)
  where id::text like 'c0000000-%';

select 'a domain that never missed is due: ' ||
  exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000001');
-- The half that keeps a hiccup cheap, and the half that makes the fix work.
select 'one miss an hour ago is held: ' ||
  not exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000002');
select 'one miss two days ago is due again: ' ||
  exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000003');
select 'six misses ten days ago is held: ' ||
  not exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000004');
select 'six misses thirty-one days ago is due: ' ||
  exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000005');
select 'an archived domain is never due: ' ||
  not exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000006');

-- Misses recorded with no date to measure them from: refreshable, because a
-- window that cannot be computed is not a window to enforce.
select 'misses with no date is still due: ' ||
  exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000007');
-- A date with no misses behind it: nothing has been earned, so nothing waits.
select 'a date with no misses is still due: ' ||
  exists (select 1 from bo_due where id = 'c0000000-0000-4000-8000-000000000008');

/*
  The counter has to agree with the queue.

  A screen reporting domains as overdue that the job will not touch is the
  denominator problem this feature would otherwise make worse: the held
  cohort would sit in "overdue" for ever, growing, with nothing to work it
  off.
*/
select 'the counter excludes what the queue holds back: ' || (
  (select overdue from public.ahrefs_overdue_counts() where tier = 3)
  =
  (select count(*) from public.ahrefs_due_domains(100000, null::smallint) where tier = 3)
);

-- And the held cohort is visible rather than merely absent.
select 'the held domains are countable: ' || (
  (select coalesce(sum(domains), 0) from public.ahrefs_backoff_counts()
   where misses in (1, 2, 6)) >= 4
);
select 'with the wait each has earned: ' || (
  (select next_attempt_days from public.ahrefs_backoff_counts() where misses = 6) = 30
);

delete from public.websites where id::text like 'c0000000-%';
reset role;
