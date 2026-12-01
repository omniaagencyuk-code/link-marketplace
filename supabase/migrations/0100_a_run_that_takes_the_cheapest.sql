/*
  A third approval mode: take the cheapest offer on a contested domain.

  The duplicates queue holds the decision a person makes - a publisher
  answers, so does a reseller who carries them, and somebody chooses. 0058
  and 0059 gave the uncontested queue a background run because eight
  thousand drafts cannot be approved a hundred at a time by somebody holding
  a tab open. The contested side had no such thing, and at 2,898 domains the
  realistic alternative to a sweep was not a careful choice on each of them,
  it was the queue never being worked.

  Which draft wins is decided in TypeScript, not here, and deliberately:
  comparing two prices means converting them, the rates live in
  `fx_rates` behind `fxService`, and a `cheapest` written in SQL would be a
  second copy of a rule `src/lib/sourcing/cheapest.ts` already owns. All this
  migration does is let a run record which mode it is.

  Additive, and safe in either deploy order. Widening a check constraint
  cannot reject anything that was accepted before, so the running code keeps
  working the moment this lands; the new code needs it first, which is why
  it is run before the deploy rather than after. 0097 is why that sentence
  is written down.
*/

-- Idempotent: dropping by name first, so a second run re-adds the same
-- constraint rather than failing on the duplicate.
alter table public.draft_approval_runs
  drop constraint if exists draft_approval_runs_mode_known;

alter table public.draft_approval_runs
  add constraint draft_approval_runs_mode_known
  check (mode in ('confident', 'priced', 'cheapest'));
