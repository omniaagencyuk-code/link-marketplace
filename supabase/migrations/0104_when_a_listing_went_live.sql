/*
  When a listing became buyable, which is not when its row was created.

  `created_at` is the moment a row appeared - a CSV import, an approved
  draft, somebody typing a domain in. A listing is not for sale then:
  approving a draft produces a listing priced at zero and switched off, the
  pricing run gives it a price, and publishing is the step that makes it
  buyable. Weeks can separate the two, and the publish backlog exists
  because they routinely do.

  So this is a second date and not a replacement. The first says when we got
  the domain; this says when a customer could first buy from it.

  ## Why a trigger and not a write where it is published

  Three places turn a listing active today: the publish run, the CSV
  importer, and the archive toggle on /admin/websites. A stamp written at
  one of them is a stamp missing from the other two, and a fourth caller
  next year would miss it silently - the column would simply be emptier than
  it should be, with nothing to say so. The database does it instead, for
  the same reason `sales_suppressions` is a trigger: a rule that depends on
  every future caller remembering it is not a rule.

  ## First time only

  Stamped when a listing becomes active and has no stamp yet, so a site
  archived for a year and restored keeps the date it first went live rather
  than reading as new inventory. "When did this enter the marketplace" has
  one answer, and it is the first one.

  ## It starts empty, and that is honest

  Nothing in the database records when any existing listing went live -
  `updated_at` is the last edit, and the transition was never written down.
  So every row that is already active gets null and keeps it. Filling them
  with `created_at` would be inventing a date, and this column is read as a
  measurement: `unknown` is a real answer, the same rule the niche rules and
  the planner's blank metrics follow.

  Additive and safe in either deploy order. The column is nullable with no
  default, the triggers only ever fill a null, and nothing existing reads it.
*/

alter table public.websites
  add column if not exists went_live_at timestamptz;

comment on column public.websites.went_live_at is
  'When this listing first became active, and so buyable. Null for every listing that went live before 0104 - the transition was never recorded and filling it in would be inventing a date. Set by trigger, because three callers can publish and a fourth would forget.';

create or replace function public.websites_stamp_went_live()
returns trigger
language plpgsql
as $$
begin
  /*
    `is distinct from` rather than `<>`, because the old status is null on an
    insert and `null <> 'active'` is null, which would take the else branch
    and leave a listing imported straight to active unstamped.
  */
  if new.status = 'active'
     and (tg_op = 'INSERT' or old.status is distinct from 'active')
     and new.went_live_at is null
  then
    new.went_live_at := timezone('utc', now());
  end if;

  return new;
end;
$$;

comment on function public.websites_stamp_went_live() is
  'Stamps went_live_at the first time a listing becomes active - see 0104.';

drop trigger if exists websites_stamp_went_live on public.websites;

create trigger websites_stamp_went_live
  before insert or update on public.websites
  for each row
  execute function public.websites_stamp_went_live();
