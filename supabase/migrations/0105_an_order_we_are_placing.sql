/*
  Orders we are placing with webmasters.

  The other side of the business from `orders`, which are a customer's: those
  are priced from the marketplace, paid through Stripe, and delivered. These
  are placements we are buying - a domain, what the webmaster charges, who to
  write to - built from a pasted spreadsheet or typed in by hand.

  Deliberately not an extension of `orders`. A row there is money a customer
  has paid us and a promise we owe them; a row here is money we are about to
  spend. Sharing a table would mean every query about either one carrying a
  clause to say which it meant, and the first one that forgot would put a
  purchase in somebody's account history.

  ## Internal, on the terms the Sales Centre's tables are

  Costs and a named person's address, which is `prospect_contacts`-grade
  twice over. One policy, and it is the admin's: no customer-facing policy,
  and none should be added. `websites` is reachable by the application on the
  service role and that is how this will be read too.

  ## Why the provenance columns are not optional

  An address here reaches a real webmaster with a price attached, and the
  decision was that a file may bring in addresses for sites we do not carry -
  so `website_contacts` is not the vouching authority it is elsewhere. What
  replaces it is being able to say, afterwards, exactly where an address came
  from: which file, which row, pasted or typed. `listing_drafts` records the
  `prompt_version` that read it for the same reason, and AGENTS.md says why -
  where something came from is the part that cannot be recovered later.

  Nothing here sends anything. There is no status past `confirmed`, no
  approval column and no outbound table yet; those arrive with the sending,
  and the approval gate `outbound_emails` has will be copied rather than
  reinvented when they do.
*/

create table if not exists public.buying_orders (
  id uuid primary key default gen_random_uuid(),

  -- What somebody calls it on the screen. Not a reference number: those get
  -- quoted to suppliers and then have to stay stable, which is a decision
  -- for when these are actually sent.
  name text not null check (length(btrim(name)) between 1 and 120),

  status text not null default 'draft' check (status in ('draft', 'confirmed', 'cancelled')),

  notes text,

  /*
    Who built it. Text rather than a foreign key, like `outbound_emails`
    `approved_by` and the sourcing runs: an administrator signs in with a
    shared password and carries no `auth.uid()`, so there is no id to point
    at. See `admin-access.ts` for why that is still being retired.
  */
  created_by text,
  confirmed_by text,
  confirmed_at timestamptz,

  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),

  -- Confirming is what will release the emails, so it cannot be a state
  -- somebody is in without having said who they are and when.
  constraint buying_orders_confirmed_needs_a_person
    check ((status <> 'confirmed') or (confirmed_by is not null and confirmed_at is not null))
);

comment on table public.buying_orders is
  'An order of placements we are buying from webmasters. Internal: holds costs and contacts. No customer-facing policy - see 0105.';
comment on column public.buying_orders.status is
  'draft until somebody confirms it. Confirmed cannot be reached without a named person and a timestamp, the rule outbound_emails already enforces for sending.';

create table if not exists public.buying_order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.buying_orders (id) on delete cascade,

  domain text not null check (position('.' in domain) > 1),
  contact_email text not null check (position('@' in contact_email) > 1),

  /*
    Never a figure without its currency. The column pair exists for the
    reason 0019 never converts a stored cost and `publishers/rules.ts`
    refuses an unlabelled price: a number whose currency was guessed becomes
    a cost we never agreed to. The check makes that structural rather than
    something the reader remembers.
  */
  cost_minor integer not null check (cost_minor > 0),
  cost_currency text not null check (length(cost_currency) = 3),

  sell_minor integer check (sell_minor is null or sell_minor > 0),
  sell_currency text check (sell_currency is null or length(sell_currency) = 3),
  constraint buying_order_lines_sell_needs_a_currency
    check ((sell_minor is null) = (sell_currency is null)),

  anchor text,
  target_url text,
  notes text,

  /*
    Where this line came from, which is the whole of the vouching.

    `source_row` counts the header, so it is the number the spreadsheet shows
    the person looking at the same file - an error naming row 2 when the
    screen says 3 is an error nobody can act on.
  */
  source text not null default 'manual' check (source in ('csv', 'manual')),
  source_file text,
  source_row integer check (source_row is null or source_row > 0),
  constraint buying_order_lines_csv_knows_its_row
    check (source <> 'csv' or (source_file is not null and source_row is not null)),

  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

comment on table public.buying_order_lines is
  'One placement we are buying. Internal: a cost and a named person''s address. Carries where it came from, because a file may bring addresses for sites we do not carry - see 0105.';
comment on column public.buying_order_lines.source_row is
  'The row in the uploaded file, counting the header, so it matches what the spreadsheet shows.';

-- The two questions asked of these: the lines of one order, and whether we
-- have bought from this domain before.
create index if not exists buying_order_lines_order_idx
  on public.buying_order_lines (order_id);

create index if not exists buying_order_lines_domain_idx
  on public.buying_order_lines (domain);

create index if not exists buying_orders_status_created_idx
  on public.buying_orders (status, created_at desc);

alter table public.buying_orders enable row level security;
alter table public.buying_order_lines enable row level security;

/*
  One policy each, and it is the admin's. Nothing a customer may read: these
  hold what we pay and who we pay it to, and an ambient grant over that is
  the standing invitation to price against us that the planner's tables are
  explicitly protected from.
*/
do $$ begin
  create policy "Admins manage buying orders"
    on public.buying_orders for all
    using (public.is_admin())
    with check (public.is_admin());
exception when duplicate_object then null; end; $$;

do $$ begin
  create policy "Admins manage buying order lines"
    on public.buying_order_lines for all
    using (public.is_admin())
    with check (public.is_admin());
exception when duplicate_object then null; end; $$;

do $$ begin
  create trigger buying_orders_set_updated_at
    before update on public.buying_orders
    for each row execute function public.set_updated_at();
exception when duplicate_object then null; end; $$;

do $$ begin
  create trigger buying_order_lines_set_updated_at
    before update on public.buying_order_lines
    for each row execute function public.set_updated_at();
exception when duplicate_object then null; end; $$;
