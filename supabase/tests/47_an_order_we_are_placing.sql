\pset tuples_only on
\pset format unaligned

-- ---------------------------------------------------------------------------
-- Orders we are placing with webmasters.
--
-- Two things are asserted and they are different kinds of thing.
--
-- The policies, because this table holds what we pay and the addresses we pay
-- it to. The planner's tables are explicitly kept from having an admin grant
-- for the mirror of this reason; these are kept from having a customer one.
--
-- And the constraints, because they are the half of the parsing rules that
-- survives a caller who skips the parser. `order-lines.ts` refuses a price
-- with no currency; so does the column pair, so a direct insert or a later
-- import written by somebody who never read that file cannot get round it.
-- The ones below are each written so the refusal is the assertion: an insert
-- that should fail is attempted, and the handler turns a refusal into true.
-- ---------------------------------------------------------------------------

set role postgres;

create or replace function pg_temp.refused(p_sql text)
returns boolean
language plpgsql
as $$
begin
  execute p_sql;
  return false;   -- it went in, which is the failure here
exception
  when others then return true;
end;
$$;

insert into public.buying_orders (id, name, created_by)
values ('a1000000-0000-4000-8000-000000000001', 'December links', 'andy');

select 'an order starts as a draft: ' || (
  (select status from public.buying_orders where id = 'a1000000-0000-4000-8000-000000000001') = 'draft'
);

/*
  Confirming is what will release the emails, so it cannot be a state
  somebody is in without having said who they are and when. The same rule
  `outbound_emails` enforces for sending, copied rather than reinvented.
*/
select 'confirmed needs a named person: ' || pg_temp.refused($$
  update public.buying_orders set status = 'confirmed'
  where id = 'a1000000-0000-4000-8000-000000000001'
$$);

update public.buying_orders
   set status = 'confirmed', confirmed_by = 'andy', confirmed_at = timezone('utc', now())
 where id = 'a1000000-0000-4000-8000-000000000001';
select 'and goes through with one: ' || (
  (select status from public.buying_orders where id = 'a1000000-0000-4000-8000-000000000001') = 'confirmed'
);

-- ------------------------------------------------------------------ lines
insert into public.buying_order_lines
  (id, order_id, domain, contact_email, cost_minor, cost_currency, source)
values ('a2000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
        'one.example', 'editor@one.example', 15000, 'USD', 'manual');

select 'a line keeps its cost and currency: ' || (
  (select cost_minor = 15000 and cost_currency = 'USD'
   from public.buying_order_lines where id = 'a2000000-0000-4000-8000-000000000001')
);

/*
  The rule the whole pair of columns exists for, made structural. A caller
  that never read `order-lines.ts` still cannot store a number whose currency
  was guessed, because 0019 never converts one and a cost we cannot name the
  currency of is a cost we never agreed to.
*/
select 'a cost with no currency is refused: ' || pg_temp.refused($$
  insert into public.buying_order_lines (order_id, domain, contact_email, cost_minor, cost_currency)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'a@two.example', 15000, null)
$$);

select 'and a sell price with no currency too: ' || pg_temp.refused($$
  insert into public.buying_order_lines
    (order_id, domain, contact_email, cost_minor, cost_currency, sell_minor)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'a@two.example', 15000, 'USD', 30000)
$$);

-- A currency with no price is the same mistake wearing the other hat.
select 'nor a currency with no price: ' || pg_temp.refused($$
  insert into public.buying_order_lines
    (order_id, domain, contact_email, cost_minor, cost_currency, sell_currency)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'a@two.example', 15000, 'USD', 'USD')
$$);

select 'a free placement is refused: ' || pg_temp.refused($$
  insert into public.buying_order_lines (order_id, domain, contact_email, cost_minor, cost_currency)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'a@two.example', 0, 'USD')
$$);

select 'and something that is not an address: ' || pg_temp.refused($$
  insert into public.buying_order_lines (order_id, domain, contact_email, cost_minor, cost_currency)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'not-an-address', 15000, 'USD')
$$);

/*
  Provenance. The decision was that a file may bring addresses for sites we do
  not carry, so `website_contacts` is not vouching for these - being able to
  say which file and which row is what replaces it, and a csv line that
  cannot say is refused rather than stored unattributable.
*/
select 'a csv line must say where it came from: ' || pg_temp.refused($$
  insert into public.buying_order_lines
    (order_id, domain, contact_email, cost_minor, cost_currency, source)
  values ('a1000000-0000-4000-8000-000000000001', 'two.example', 'a@two.example', 15000, 'USD', 'csv')
$$);

insert into public.buying_order_lines
  (order_id, domain, contact_email, cost_minor, cost_currency, source, source_file, source_row)
values ('a1000000-0000-4000-8000-000000000001', 'three.example', 'a@three.example',
        20000, 'GBP', 'csv', 'december.csv', 7);
select 'and one that does is kept with its row: ' || (
  (select source_row = 7 and source_file = 'december.csv'
   from public.buying_order_lines where domain = 'three.example')
);

-- Lines belong to their order and go with it.
delete from public.buying_orders where id = 'a1000000-0000-4000-8000-000000000001';
select 'deleting an order takes its lines: ' || (
  not exists (select 1 from public.buying_order_lines
              where order_id = 'a1000000-0000-4000-8000-000000000001')
);

reset role;

-- ------------------------------------------------------------- who may read
set role postgres;
insert into public.buying_orders (id, name) values ('a1000000-0000-4000-8000-000000000002', 'Visible?');
insert into public.buying_order_lines (order_id, domain, contact_email, cost_minor, cost_currency)
values ('a1000000-0000-4000-8000-000000000002', 'four.example', 'a@four.example', 15000, 'USD');
reset role;

set role anon;
select 'anon cannot read what we are buying: ' || (
  not exists (select 1 from public.buying_orders where id = 'a1000000-0000-4000-8000-000000000002')
);
select 'nor what we pay for it: ' || (
  not exists (select 1 from public.buying_order_lines where domain = 'four.example')
);
reset role;

set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
select 'a signed-in customer cannot either: ' || (
  not exists (select 1 from public.buying_orders where id = 'a1000000-0000-4000-8000-000000000002')
);
select 'nor see a publisher''s address: ' || (
  not exists (select 1 from public.buying_order_lines where domain = 'four.example')
);
-- And cannot put one there, which an insert policy would have allowed.
select 'nor add a line of their own: ' || pg_temp.refused($$
  insert into public.buying_order_lines (order_id, domain, contact_email, cost_minor, cost_currency)
  values ('a1000000-0000-4000-8000-000000000002', 'five.example', 'a@five.example', 1, 'USD')
$$);
reset role;
reset request.jwt.claim.sub;

set role postgres;
delete from public.buying_orders where id::text like 'a1000000-%';
reset role;
