/*
  A domain Ahrefs has no data for was retried every night, for ever.

  The rule in `refresh-service.ts` is right as far as it goes: a domain the
  API returned nothing for is left unstamped, so it stays due and is tried
  again rather than being recorded as fresh with no new data. What was
  missing is any point at which it stops.

  So the same forty-odd domains came back every run. The failure count sat
  between 46 and 70 for ten consecutive nights while the refreshed count
  swung from 4 to 3,953 - the tell that it is one cohort rather than new
  failures. Ahrefs charges for them the same as for a domain it answers
  about, around 40 units each: roughly 2,000 units a night, 22,700 across
  those ten runs, buying nothing. On 13 December, 4 domains refreshed and 48
  failed for 2,148 units - 92% of the night's spend on domains that have
  never once returned data.

  The fix is to remember the misses and back off, rather than to give up.

  ## Why backing off and not a dead flag

  A domain Ahrefs has nothing for today is not necessarily a domain it will
  never have anything for - a new site gets indexed, a parked one is
  revived. A flag saying "never ask again" needs a person to clear it, and
  nobody will, so the listing stays unmeasured for ever at the other
  extreme. The window doubles instead, and a single success clears it.

      misses   next attempt
           1   after 1 day   (an API hiccup costs nothing)
           2   after 2 days
           3   after 4 days
           4   after 8 days
           5   after 16 days
          6+   after 30 days (the cap)

  One miss still retries the next night, so a transient failure behaves
  exactly as it does today. By the sixth the domain is asked about monthly,
  which turns ~2,000 units a night into ~2,000 a month for the same cohort.

  ## Where the rule lives

  In SQL, once. `ahrefs_due_domains` already decides what is due and the
  application already trusts it, so putting the backoff anywhere else would
  be a second schedule to keep in step with this one. TypeScript's share is
  to count: add one on a miss, set zero on a success.

  Additive and safe in either deploy order. The columns default to zero, so
  before the deploy nothing is backed off and the functions behave exactly
  as they did; after it, the counter starts filling. Neither function
  changes its signature or its return shape.
*/

alter table public.websites
  add column if not exists ahrefs_misses smallint not null default 0;

alter table public.websites
  add column if not exists ahrefs_last_miss_at timestamptz;

comment on column public.websites.ahrefs_misses is
  'Consecutive refresh attempts Ahrefs returned no metrics for. Zeroed by any success. Drives the backoff in ahrefs_due_domains - see 0102.';
comment on column public.websites.ahrefs_last_miss_at is
  'When the last of those attempts was. Null when ahrefs_misses is 0.';

/*
  How long to wait after this many consecutive misses.

  Its own function so the two callers below cannot disagree about it, and so
  a test can ask it directly rather than inferring the schedule from which
  rows come back.
*/
create or replace function public.ahrefs_backoff_days(p_misses integer)
returns integer
language sql
immutable
parallel safe
as $$
  select case
    when coalesce(p_misses, 0) <= 0 then 0
    -- 1 -> 1, 2 -> 2, 3 -> 4, 4 -> 8, 5 -> 16, then held at 30.
    else least(30, (2 ^ (least(coalesce(p_misses, 0), 6) - 1))::integer)
  end;
$$;

comment on function public.ahrefs_backoff_days(integer) is
  'Days to wait before asking Ahrefs about a domain again, by consecutive misses. Doubling, capped at 30 - see 0102.';

revoke all on function public.ahrefs_backoff_days(integer) from public;
grant execute on function public.ahrefs_backoff_days(integer) to anon, authenticated, service_role;

/*
  Due, and not inside its backoff window.

  Same signature, same ordering, same tier handling. The only new clause is
  the last one, and it is written so that a domain with no misses - which is
  every domain until the deploy lands - is unaffected by it.
*/
create or replace function public.ahrefs_due_domains(p_limit integer, p_tier smallint)
returns table (id uuid, domain text, tier smallint)
language sql
volatile
security definer
set search_path = public
as $$
  with settings as (select * from public.refresh_settings where id)
  select w.id, w.domain, coalesce(w.ahrefs_tier, 3)::smallint as tier
  from public.websites w
  cross join settings s
  where w.status <> 'archived'
    -- Null means every tier, so one function serves the nightly job and a
    -- person picking a tier off the screen.
    and (p_tier is null or coalesce(w.ahrefs_tier, 3) = p_tier)
    and (
      w.last_ahrefs_refresh_at is null
      or w.last_ahrefs_refresh_at < timezone('utc', now()) - make_interval(
        days => case coalesce(w.ahrefs_tier, 3)
          when 1 then s.tier1_interval_days
          when 2 then s.tier2_interval_days
          else s.tier3_interval_days
        end
      )
    )
    /*
      Not inside the window its misses have earned it.

      Two clauses, not three. A `coalesce(ahrefs_misses, 0) = 0` test reads
      like the thing protecting every healthy domain and is dead code:
      `ahrefs_backoff_days(0)` is 0, so the comparison below already admits
      any domain whose last miss is in the past, which a zero-miss domain's
      either is or does not have. It was written, found unkillable by
      mutation - no change to it could make a single assertion fail - and
      taken out. What keeps a never-missed domain refreshable is the null
      test and the zero-day window, and both of those are asserted.
    */
    and (
      w.ahrefs_last_miss_at is null
      or w.ahrefs_last_miss_at < timezone('utc', now())
         - make_interval(days => public.ahrefs_backoff_days(w.ahrefs_misses))
    )
  order by coalesce(w.ahrefs_tier, 3), w.last_ahrefs_refresh_at nulls first, w.id
  limit greatest(0, p_limit);
$$;

revoke all on function public.ahrefs_due_domains(integer, smallint) from public;
grant execute on function public.ahrefs_due_domains(integer, smallint) to service_role;

/*
  The same clause in the counter, because the two have to agree.

  They are already written to the same predicate - a screen saying 616 are
  due over a job that refreshes a different set is how the denominators on
  that page stopped meaning anything. A domain being waited out is not due,
  so it is not counted as overdue either.
*/
create or replace function public.ahrefs_overdue_counts()
returns table (tier smallint, overdue bigint, total bigint)
language sql
stable
security definer
set search_path = public
as $$
  with settings as (select * from public.refresh_settings where id),
  scoped as (
    select
      coalesce(w.ahrefs_tier, 3)::smallint as tier,
      w.last_ahrefs_refresh_at,
      w.ahrefs_misses,
      w.ahrefs_last_miss_at,
      case coalesce(w.ahrefs_tier, 3)
        when 1 then s.tier1_interval_days
        when 2 then s.tier2_interval_days
        else s.tier3_interval_days
      end as interval_days
    from public.websites w
    cross join settings s
    where w.status <> 'archived'
  )
  select
    tier,
    count(*) filter (
      where (
        last_ahrefs_refresh_at is null
        or last_ahrefs_refresh_at < timezone('utc', now()) - make_interval(days => interval_days)
      )
      -- The same two clauses, for the same reason.
      and (
        ahrefs_last_miss_at is null
        or ahrefs_last_miss_at < timezone('utc', now())
           - make_interval(days => public.ahrefs_backoff_days(ahrefs_misses))
      )
    ) as overdue,
    count(*) as total
  from scoped
  group by tier
  order by tier;
$$;

revoke all on function public.ahrefs_overdue_counts() from public;
grant execute on function public.ahrefs_overdue_counts() to service_role;

/*
  How many domains are being waited out, and how long they have been failing.

  A new function rather than a column on `ahrefs_overdue_counts`, which would
  have meant dropping and recreating it: a cohort that quietly stops being
  counted as due is exactly the kind of thing that should be visible
  somewhere, and this is cheap enough to put on the refresh screen.
*/
create or replace function public.ahrefs_backoff_counts()
returns table (misses smallint, domains bigint, next_attempt_days integer)
language sql
stable
security definer
set search_path = public
as $$
  select
    w.ahrefs_misses,
    count(*),
    public.ahrefs_backoff_days(w.ahrefs_misses)
  from public.websites w
  where w.status <> 'archived'
    and coalesce(w.ahrefs_misses, 0) > 0
  group by w.ahrefs_misses
  order by w.ahrefs_misses;
$$;

revoke all on function public.ahrefs_backoff_counts() from public;
grant execute on function public.ahrefs_backoff_counts() to service_role;
