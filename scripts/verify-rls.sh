#!/usr/bin/env bash
#
# Prove the row level security policies do what the comments claim.
#
# Runs every migration against a throwaway PostgreSQL 16 database, then asks
# the questions that matter as each role: can a stranger read the inventory,
# can a customer read our cost prices, and can the admin area write at all.
#
# The last of those is not hypothetical. The admin signs in with a shared
# password rather than through Supabase Auth, so its requests carry no
# auth.uid() and is_admin() is false - which is why every admin write was
# refused until they were moved to the service-role client. Test 02 pins that
# behaviour so the reason is visible rather than folklore.
#
# Needs a local postgres. Nothing here touches the real project.
#
#   ./scripts/verify-rls.sh [port]
#
set -uo pipefail

PORT="${1:-5433}"
PSQL="psql -h /tmp -p $PORT -U postgres"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! $PSQL -tAc 'select 1' >/dev/null 2>&1; then
  echo "No PostgreSQL on port $PORT. Start one, e.g.:"
  echo "  initdb -D /var/tmp/pgverify -U postgres --auth=trust"
  echo "  pg_ctl -D /var/tmp/pgverify -o '-k /tmp -p $PORT' start"
  exit 1
fi

$PSQL -tAc 'drop database if exists pp_rls_test' >/dev/null
$PSQL -tAc 'create database pp_rls_test' >/dev/null

run() { $PSQL -d pp_rls_test -q "$@"; }

run -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/00_supabase_shim.sql" || exit 1

# Each migration is applied, then applied again straight away.
#
# The second run is the real scenario: these are pasted into the Supabase SQL
# editor by hand, and one that half applies has to be safe to retry. It is
# checked here rather than at the end because a migration that renames a
# column cannot be replayed once a later one has renamed it again - and
# nobody does that anyway. Migrations run in order, once.
#
# From 0017 only: everything before it predates the check and has long since
# been applied to the live database, so it will never run again.
RERUN_FROM="0017"
rerun_failures=0

for migration in "$ROOT"/supabase/migrations/*.sql; do
  # The .paste.sql copies are the same statements, flattened for the SQL
  # editor. Applying them here would run every migration twice.
  case "$migration" in *.paste.sql) continue;; esac

  if ! run -v ON_ERROR_STOP=1 -f "$migration" >/dev/null 2>&1; then
    echo "MIGRATION FAILED: $(basename "$migration")"
    run -v ON_ERROR_STOP=1 -f "$migration" 2>&1 | grep ERROR | head -3
    exit 1
  fi

  if [[ ! "$(basename "$migration")" < "$RERUN_FROM" ]]; then
    if ! run -v ON_ERROR_STOP=1 -f "$migration" >/dev/null 2>&1; then
      echo "NOT RE-RUNNABLE: $(basename "$migration")"
      run -v ON_ERROR_STOP=1 -f "$migration" 2>&1 | grep ERROR | head -2
      rerun_failures=$((rerun_failures + 1))
    fi
  fi
done
echo "all migrations applied"
if [ "$rerun_failures" -eq 0 ]; then
  echo "and every migration from $RERUN_FROM survives being run twice"
fi

# The flattened copies are generated. If one has drifted from its migration,
# the stale copy is the one somebody pastes into the SQL editor.
#
# Compared against what the file held a moment ago rather than against git.
# `git diff` answered "changed" for every file in a checkout with no .git -
# a tarball, a vendored copy, a Docker build context - so a clone with no
# history reported all 85 copies as drifted, which is both wrong and the
# kind of wrong that gets a real one ignored. What is on disk before and
# after regenerating is the question being asked anyway.
drift=0
for paste in "$ROOT"/supabase/migrations/*.paste.sql; do
  [ -e "$paste" ] || continue
  source_file="${paste%.paste.sql}.sql"
  before="$(cat "$paste")"
  node "$ROOT/scripts/flatten-migration.mjs" "$source_file" >/dev/null
  if [ "$before" != "$(cat "$paste")" ]; then
    echo "STALE PASTE COPY: $(basename "$paste") - it has been regenerated, commit it"
    drift=$((drift + 1))
  fi
done
if [ "$drift" -eq 0 ]; then
  echo "the flattened copies match their migrations"
fi
echo

# ---------------------------------------------------------------- the tests
#
# Everything below is captured as well as printed, because psql exits 0
# whatever a query returns: a `select 'x: ' || (...)` that answers false is a
# failed assertion and a successful command. Until this was added the script
# exited 0 with failures on screen, which is the worst way for a check to be
# wrong - it looks like it ran.
#
# The grading at the end is one rule: an assertion that passes prints true.
# Six assertions used to print false on purpose, phrased as statements of
# fact ("the nightly import is off by default: false"); they now read "... is
# off by default: true" so that nothing in a passing run prints false and the
# rule needs no list of exceptions. Keep it that way when adding one.
ASSERTIONS="$(mktemp)"
trap 'rm -f "$ASSERTIONS"' EXIT

{
echo "--- reads by role ---"
run -f "$ROOT/supabase/tests/01_reads.sql" 2>&1 | grep -v '^$'
echo
echo "--- a write with no Supabase identity (must be refused) ---"
run -f "$ROOT/supabase/tests/02_write_without_identity.sql" 2>&1 | grep -v '^$'
echo
echo "--- the same write as the service role (must succeed) ---"
run -f "$ROOT/supabase/tests/03_write_as_service_role.sql" 2>&1 | grep -v '^$'
echo
echo "--- delivering a placement and disputing it ---"
run -f "$ROOT/supabase/tests/11_delivery_review.sql" 2>&1 | grep -v '^$'
echo
echo "--- auth rate limiting ---"
run -f "$ROOT/supabase/tests/04_rate_limits.sql" 2>&1 | grep -v '^$'
echo
echo "--- admin accounts (grant, revoke, and who may do either) ---"
run -f "$ROOT/supabase/tests/05_admin_accounts.sql" 2>&1 | grep -v '^$'
echo
echo "--- payments, status history and webhook replay ---"
run -f "$ROOT/supabase/tests/06_payments.sql" 2>&1 | grep -v '^$'
echo
echo "--- ahrefs refresh: tiering, overdue, budget and run locking ---"
run -f "$ROOT/supabase/tests/07_ahrefs_refresh.sql" 2>&1 | grep -v '^$'
echo
echo "--- prices by niche ---"
run -f "$ROOT/supabase/tests/08_niche_prices.sql" 2>&1 | grep -v '^$'
echo
echo "--- publisher contacts ---"
run -f "$ROOT/supabase/tests/09_publisher_contacts.sql" 2>&1 | grep -v '^$'
echo
echo "--- promo codes (nobody but the service role may read them) ---"
run -f "$ROOT/supabase/tests/15_promo_codes.sql" 2>&1 | grep -v '^$'
echo
echo "--- gmail import: the allowlist and who can read the mail ---"
run -f "$ROOT/supabase/tests/13_gmail_import.sql" 2>&1 | grep -v '^$'
echo
echo "--- an unmentioned topic costs what sensitive content costs ---"
run -f "$ROOT/supabase/tests/12_assumed_niche_rates.sql" 2>&1 | grep -v '^$'
echo
echo "--- order items follow their order ---"
run -f "$ROOT/supabase/tests/10_order_item_status.sql" 2>&1 | grep -v '^$'
echo
echo "--- a page's sections: what a stranger may read, and reordering ---"
run -f "$ROOT/supabase/tests/14_page_sections.sql" 2>&1 | grep -v '^$'
echo
echo "--- the sales centre: approval, suppression, caps and who may look ---"
run -f "$ROOT/supabase/tests/16_sales_centre.sql" 2>&1 | grep -v '^$'
echo
echo "--- the link gap finder: two budgets, and who reads whose report ---"
run -f "$ROOT/supabase/tests/17_link_gap.sql" 2>&1 | grep -v '^$'
echo
echo "--- saved sites, and the suggestion cache ---"
run -f "$ROOT/supabase/tests/18_gap_projects.sql" 2>&1 | grep -v '^$'
echo
echo "--- the publisher inbox's counts, done in SQL ---"
run -f "$ROOT/supabase/tests/19_publisher_inbox_counts.sql" 2>&1 | grep -v '^$'
echo
echo "--- what an approve-all may touch ---"
run -f "$ROOT/supabase/tests/20_approve_all_drafts.sql" 2>&1 | grep -v '^$'
echo
echo "--- senders we will not buy from ---"
run -f "$ROOT/supabase/tests/21_blocked_senders.sql" 2>&1 | grep -v '^$'
echo
echo "--- pricing every service in one statement ---"
run -f "$ROOT/supabase/tests/22_pricing_bulk.sql" 2>&1 | grep -v '^$'
echo
echo "--- publishing the backlog ---"
run -f "$ROOT/supabase/tests/23_publish_backlog.sql" 2>&1 | grep -v '^$'
echo
echo "--- one page of the admin website table ---"
run -f "$ROOT/supabase/tests/24_admin_website_page.sql" 2>&1 | grep -v '^$'
echo
echo "--- selecting a whole filter, a window at a time ---"
run -f "$ROOT/supabase/tests/25_admin_ids_in_pages.sql" 2>&1 | grep -v '^$'
echo
echo "--- the admin dashboard's arithmetic ---"
run -f "$ROOT/supabase/tests/26_admin_dashboard.sql" 2>&1 | grep -v '^$'
echo
echo "--- the customer dashboard, and whose figures it shows ---"
run -f "$ROOT/supabase/tests/27_customer_dashboard.sql" 2>&1 | grep -v '^$'
echo
echo "--- a niche page's preview ---"
run -f "$ROOT/supabase/tests/28_niche_preview.sql" 2>&1 | grep -v '^$'

echo
echo "--- one page of the admin order table ---"
run -f "$ROOT/supabase/tests/29_admin_order_page.sql" 2>&1 | grep -v '^$'

echo
echo "--- the homepage's niche counts ---"
run -f "$ROOT/supabase/tests/30_niche_counts.sql" 2>&1 | grep -v '^$'
run -f "$ROOT/supabase/tests/31_homepage_category_reads.sql" 2>&1 | grep -v '^$'
run -f "$ROOT/supabase/tests/32_category_read_spend.sql" 2>&1 | grep -v '^$'
run -f "$ROOT/supabase/tests/33_link_building_planner.sql" 2>&1 | grep -v '^$'

echo
echo "--- the customer's own reference on an order ---"
run -f "$ROOT/supabase/tests/34_customer_reference.sql" 2>&1 | grep -v '^$'

echo
echo "--- requests for bulk and agency pricing ---"
run -f "$ROOT/supabase/tests/35_pricing_enquiries.sql" 2>&1 | grep -v '^$'

echo
echo "--- the header and footer menus: public to read, admin to write ---"
run -f "$ROOT/supabase/tests/36_navigation_menus.sql" 2>&1 | grep -v '^$'

echo
echo "--- the inventory is not a download ---"
run -f "$ROOT/supabase/tests/37_the_inventory_is_not_a_download.sql" 2>&1 | grep -v '^$'

echo
echo "--- a publisher offering us their site ---"
run -f "$ROOT/supabase/tests/38_publisher_submissions.sql" 2>&1 | grep -v '^$'

echo
echo "--- a buyer is not a scraper: clearing an inventory budget ---"
run -f "$ROOT/supabase/tests/39_a_buyer_is_not_a_scraper.sql" 2>&1 | grep -v '^$'

echo
echo "--- a niche page reads its own niche ---"
run -f "$ROOT/supabase/tests/40_a_niche_page_reads_its_own_niche.sql" 2>&1 | grep -v '^$'

echo
echo "--- what a package would cost us ---"
run -f "$ROOT/supabase/tests/41_what_a_package_would_cost_us.sql" 2>&1 | grep -v '^$'

echo
echo "--- a tier needs a typical price ---"
run -f "$ROOT/supabase/tests/42_a_tier_needs_a_typical_price.sql" 2>&1 | grep -v '^$'

run -f "$ROOT/supabase/tests/43_a_domain_ahrefs_has_nothing_for.sql" 2>&1 | grep -v '^$'

run -f "$ROOT/supabase/tests/44_a_site_may_grow_more_than_a_hundredfold.sql" 2>&1 | grep -v '^$'

run -f "$ROOT/supabase/tests/45_when_a_listing_arrived.sql" 2>&1 | grep -v '^$'

run -f "$ROOT/supabase/tests/46_when_a_listing_went_live.sql" 2>&1 | grep -v '^$'

run -f "$ROOT/supabase/tests/47_an_order_we_are_placing.sql" 2>&1 | grep -v '^$'
} | tee "$ASSERTIONS"

# ------------------------------------------------------------- the verdict
#
# `: f` as well as `: false`: a `raise notice '... : %', (expr)` prints a
# boolean as t or f, and a dozen of these tests report that way.
assertion_failures=$(grep -cE ': (false|f)( \(|$)' "$ASSERTIONS" || true)
passed=$(grep -cE ': (true|t)( \(|$)' "$ASSERTIONS" || true)

echo
echo "--- verdict ---"
echo "$passed assertions passed, $assertion_failures failed"

# A run that asserted nothing is not a pass. The suites below are chained
# together by hand, so a missing file or a psql that cannot connect would
# otherwise read as silence and be reported as success.
if [ "$passed" -lt 400 ]; then
  echo "FAILED: only $passed assertions ran - something did not execute"
  exit 1
fi

# A syntax error is never an expected outcome.
#
# Several of these suites deliberately provoke an ERROR - a refused insert
# under row level security, a check violation, a privilege denial - so the
# output cannot simply be failed on the word. A *syntax* error is different:
# it means a statement never ran, and the assertion it was carrying silently
# vanished from the count rather than failing. That is how a broken check
# passes.
syntax_errors=$(grep -cE 'ERROR:  syntax error' "$ASSERTIONS" || true)
if [ "$syntax_errors" -gt 0 ]; then
  echo "FAILED: $syntax_errors statements did not parse, so their assertions never ran"
  grep -nE 'ERROR:  syntax error' "$ASSERTIONS"
  exit 1
fi

if [ "$assertion_failures" -gt 0 ]; then
  echo "FAILED: $assertion_failures assertions below"
  grep -nE ': (false|f)( \(|$)' "$ASSERTIONS"
  exit 1
fi

if [ "$rerun_failures" -gt 0 ]; then
  echo "FAILED: $rerun_failures migrations are not safe to run twice"
  exit 1
fi

if [ "$drift" -gt 0 ]; then
  echo "FAILED: $drift flattened copies have drifted from their migrations"
  exit 1
fi

echo "all good"

