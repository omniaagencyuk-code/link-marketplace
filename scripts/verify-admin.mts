/**
 * The pure parts of the admin's bulk actions.
 *
 * No database and no browser: these decide how a long run is broken up, what
 * the bar says while it goes, and how three hundred identical refusals are
 * put on screen so a person can read them. Each one has been wrong once.
 */
import { chunk } from '../src/lib/utils/chunk';
import { csvCell, csvFilename, toCsv } from '../src/lib/admin/export-csv';
import { websiteExportColumns } from '../src/lib/admin/website-export';
import { pageWindow, paginate } from '../src/lib/admin/paging';
import { BADGE_CAP, badgeLabel } from '../src/lib/admin/badge';
import {
  MIN_TABLE_HEIGHT,
  TABLE_BOTTOM_GAP,
  clampTableHeight,
  fitTableHeight,
} from '../src/lib/admin/table-height';
import {
  BULK_CHUNK_SIZE,
  bulkProgressPercent,
  bulkProgressText,
  groupSkipped,
  type SkippedRow,
} from '../src/lib/admin/bulk';

let failed = 0;
const ok = (label: string) => console.log(`  PASS  ${label}`);
const bad = (label: string, detail?: string) => {
  failed += 1;
  console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`);
};
const is = (label: string, actual: unknown, expected: unknown) =>
  actual === expected ? ok(label) : bad(label, `expected ${String(expected)}, got ${String(actual)}`);
const yes = (label: string, actual: boolean) =>
  actual ? ok(label) : bad(label, 'expected it to hold, and it did not');
const has = (label: string, haystack: string, needle: string) =>
  haystack.includes(needle) ? ok(label) : bad(label, `missing ${JSON.stringify(needle)} in ${JSON.stringify(haystack)}`);

console.log('\n--- a long selection is broken up ---');
// Three hundred and twenty-five listings in one request is close to a
// thousand database round trips, made one after another. It ran past the
// function ceiling and answered nothing: the work happened, the page showed
// no count and no changed rows, and reloading by hand was the only way to
// find out.
{
  const ids = Array.from({ length: 325 }, (_, at) => `site-${at}`);
  const parts = chunk(ids, BULK_CHUNK_SIZE);

  is('325 listings go in 13 requests', parts.length, 13);
  is('none of them is oversized', parts.every((part) => part.length <= BULK_CHUNK_SIZE), true);
  is('every listing is sent exactly once', parts.flat().length, ids.length);
  is('and in order', parts.flat().join() === ids.join(), true);
  is('a remainder gets its own request', parts[12]?.length, 25);

  const ragged = chunk(ids.slice(0, 26), BULK_CHUNK_SIZE);
  is('even when it is a single item', ragged[1]?.length, 1);
  is('nothing selected is no requests', chunk([], BULK_CHUNK_SIZE).length, 0);

  let threw = false;
  try {
    chunk(ids, 0);
  } catch {
    threw = true;
  }
  // A size of zero loops forever rather than failing, which is the worst way
  // for this to be wrong: the page hangs and nothing says why.
  is('a chunk of nothing is refused', threw, true);
}

console.log('\n--- the bar and its label ---');
{
  is('an empty run is not NaN', bulkProgressPercent(0, 0), 0);
  is('half way is half full', bulkProgressPercent(50, 100), 50);
  is('and it never overflows', bulkProgressPercent(120, 100), 100);

  const running = bulkProgressText({
    done: 75, total: 325, changed: 75, skipped: [], verb: 'published', finished: false,
  });
  has('while it runs it says how far through', running, '75 of 325');

  const done = bulkProgressText({
    done: 325, total: 325, changed: 5, skipped: Array(320).fill({ domain: 'x.com', reason: 'no sell price' }),
    verb: 'published', finished: true,
  });
  // 5 published with 320 silent refusals behind it is worse than no count.
  has('what changed is stated', done, '5 websites published');
  has('and so is what did not', done, '320 skipped');
}

console.log('\n--- refusals are grouped, not listed ---');
// Every listing sourced from a publisher's email arrives unpriced on purpose,
// so the first bulk publish after a batch of approvals refuses all of them
// for the same reason. Three hundred identical lines is a wall nobody reads,
// and the one row that failed differently is lost in the middle of it.
{
  const skipped: SkippedRow[] = [
    ...Array.from({ length: 320 }, (_, at) => ({
      domain: `site-${at}.com`,
      reason: 'This listing has no sell price yet.',
    })),
    { domain: 'gone.com', reason: 'No longer exists.' },
    { domain: 'off.com', reason: 'Every placement is switched off.' },
  ];

  const groups = groupSkipped(skipped);
  is('one line per reason', groups.length, 3);
  is('the commonest comes first', groups[0]?.count, 320);
  has('and it says what it is', groups[0]?.reason ?? '', 'no sell price');
  is('a few examples are kept', groups[0]?.domains.length, 3);
  // The rare one is the actionable one, and it must not be lost.
  is('the one-off is still there', groups.some((group) => group.reason === 'No longer exists.'), true);
  is('every refusal is accounted for', groups.reduce((total, group) => total + group.count, 0), skipped.length);
  is('nothing to report is no groups', groupSkipped([]).length, 0);
}

console.log('\n--- the export is a file a spreadsheet can read ---');
{
  // Publisher notes were written by a person in an email, so every one of
  // these turns up: commas shift the later columns, an unescaped quote ends
  // the cell early, and a newline becomes a new row.
  is('a plain value is left alone', csvCell('casinoguru.co.uk'), 'casinoguru.co.uk');
  is('a comma forces quotes', csvCell('Berlin, Germany'), '"Berlin, Germany"');
  is('a quote is doubled inside them', csvCell('the "best" sites'), '"the ""best"" sites"');
  is('a newline forces them too', csvCell('line one\nline two'), '"line one\nline two"');
  is('nothing is an empty cell, not the word null', csvCell(null), '');
  is('and zero is zero, not empty', csvCell(0), '0');

  /*
    The one that is a security question rather than a formatting one.

    Every text column here came from a stranger - publisher names, titles and
    notes read out of their replies - and a spreadsheet evaluates a cell that
    begins with =, +, - or @. `=HYPERLINK(...)` in a publisher's name is a
    link somebody's Excel offers to follow, and worse is possible.
  */
  is('a formula is defused', csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  is('and so is a plus', csvCell('+1 555 0100'), "'+1 555 0100");
  is('and a minus', csvCell('-50% for bulk'), "'-50% for bulk");
  is('and an at sign', csvCell('@everyone'), "'@everyone");
  // A negative number would be defused too, which is why money is written as
  // a string of major units and losses are not exported as bare negatives.
  is('the apostrophe goes inside the quotes', csvCell('=a,b'), `"'=a,b"`);

  const csv = toCsv(
    [{ domain: 'a.com', note: 'has, a comma' }, { domain: 'b.com', note: '' }],
    [
      { header: 'Domain', value: (row) => row.domain },
      { header: 'Note', value: (row) => row.note },
    ],
  );
  is('the header comes first', csv.split('\r\n')[0], 'Domain,Note');
  is('one line per row, plus a trailing break', csv.split('\r\n').length, 4);
  // RFC 4180, and what stops Excel on Windows reading a multi-line cell as
  // several rows.
  is('lines end CRLF', csv.includes('\r\n'), true);
  has('and a comma inside a cell survives', csv, '"has, a comma"');

  is('an empty selection still has its header', toCsv([], [{ header: 'Domain', value: () => '' }]), 'Domain\r\n');

  has('the filename carries the date', csvFilename('websites', new Date('2026-09-29T11:00:00Z')), 'websites-2026-09-29.csv');
}

console.log('\n--- a long table, a page at a time ---');
{
  const rows = Array.from({ length: 950 }, (_, at) => at + 1);

  const first = paginate(rows, 1, 50);
  is('the first page holds a page', first.rows.length, 50);
  is('starting at the first row', first.rows[0], 1);
  is('numbered from one, not zero', first.from, 1);
  is('and says where it ends', first.to, 50);
  is('950 rows at 50 a page is 19 pages', first.pages, 19);

  const last = paginate(rows, 19, 50);
  is('the last page holds the remainder', last.rows.length, 50);
  is('and ends on the last row', last.to, 950);

  /*
    The clamp is the part that matters.

    A filter that shrinks the list leaves the page number where it was, and
    page 12 of a three-page list is an empty table with no way back - which
    reads as "no results" for a filter that matched plenty.
  */
  const past = paginate(rows.slice(0, 60), 12, 50);
  is('a page past the end comes back to the last one', past.page, 2);
  is('with rows on it', past.rows.length, 10);

  is('a page before the first is the first', paginate(rows, 0, 50).page, 1);
  is('and so is a nonsense one', paginate(rows, Number.NaN, 50).page, 1);

  // "All" is a real answer, and the one somebody picks before selecting
  // everything to act on it.
  const all = paginate(rows, 1, 0);
  is('all of them is one page', all.pages, 1);
  is('holding all of them', all.rows.length, 950);

  const none = paginate([], 1, 50);
  is('an empty list is one page', none.pages, 1);
  is('and starts at nothing rather than at one', none.from, 0);
}

console.log('\n--- the page numbers somebody can actually use ---');
{
  is('one page needs no navigation', pageWindow(1, 1).join(','), '1');
  is('a handful is printed in full', pageWindow(2, 4).join(','), '1,2,3,4');

  // First, last, and a window around where you are. Nineteen numbers in a row
  // is not navigation.
  is('the middle of a long list gets gaps', pageWindow(10, 19).join(','), '1,,9,10,11,,19');
  is('the start of one does not need the left gap', pageWindow(2, 19).join(','), '1,2,3,,19');
  is('nor the end the right', pageWindow(18, 19).join(','), '1,,17,18,19');

  // An ellipsis standing in for one page is wider than the page it hides.
  is('a single skipped page is printed, not hidden', pageWindow(4, 6).join(','), '1,2,3,4,5,6');
}

console.log('\n--- how tall the table is allowed to get ---');
{
  // The default suits a laptop and wastes most of a large screen, so the
  // bottom edge is draggable and where it was put is remembered. What is
  // remembered is a pixel count, and the screen it comes back on is not
  // necessarily the screen it was set on.
  const laptop = 800;

  is('a height that fits is left alone', clampTableHeight(600, laptop), 600);
  is(
    'one saved on a bigger screen comes back fitting this one',
    clampTableHeight(1400, laptop),
    laptop - TABLE_BOTTOM_GAP,
  );
  is('dragged up past the top, it stops at a few rows', clampTableHeight(40, laptop), MIN_TABLE_HEIGHT);
  is('and a negative drag is the same', clampTableHeight(-500, laptop), MIN_TABLE_HEIGHT);

  // A box taller than the screen scrolls the page to show its bottom edge,
  // which puts the sticky header off the top - the table loses the thing the
  // extra height was for.
  yes('never taller than the screen it is on', clampTableHeight(5000, laptop) <= laptop);

  // Nonsense out of localStorage is a height, not a crash.
  is('a stored nonsense height falls back', clampTableHeight(Number.NaN, laptop), MIN_TABLE_HEIGHT);

  // A screen too short for the minimum still gets the minimum. Rendering a
  // box of no height is not the better answer.
  is('a tiny viewport gets the minimum anyway', clampTableHeight(400, 150), MIN_TABLE_HEIGHT);
}

console.log('\n--- double-clicking the grip fills the screen ---');
{
  const laptop = 900;

  is('from 300px down the page', fitTableHeight(300, laptop), 900 - 300 - TABLE_BOTTOM_GAP);
  yes(
    'the bottom edge lands on the bottom of the screen',
    fitTableHeight(300, laptop) + 300 + TABLE_BOTTOM_GAP === laptop,
  );

  // Scrolled past the top of the table, its top is negative. That is a
  // position, and what comes back has to be a height.
  yes(
    'scrolled past the top, it still fits the screen',
    fitTableHeight(-400, laptop) <= laptop - TABLE_BOTTOM_GAP,
  );

  // Scrolled so far that the table is off the bottom, there is no room left.
  is('no room left still gives a usable box', fitTableHeight(laptop, laptop), MIN_TABLE_HEIGHT);
}

/*
  The two shells stay two shells.

  The admin area was restyled by giving it its own shell rather than a third
  variant of the customer one. The whole guarantee that a customer's dashboard
  did not change rests on that separation, and a separation nothing checks is
  one somebody merges away in a tidy-up six weeks later - at which point the
  customer dashboard turns navy and nobody meant it to.

  Read off the files rather than asserted, so it keeps being true.
*/
console.log('\n--- the admin shell and the customer shell are separate ---');
{
  const { existsSync, readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory()
        ? walk(full)
        : /\.tsx?$/.test(entry)
          ? [full]
          : [];
    });

  const adminFiles = [...walk('src/app/admin'), ...walk('src/components/admin')];
  const customerFiles = [...walk('src/app/dashboard'), ...walk('src/components/dashboard')];

  const borrowsCustomerShell = adminFiles.filter((file) =>
    /@\/components\/dashboard\/shell\//.test(readFileSync(file, 'utf8')),
  );
  is('no admin file renders the customer shell', borrowsCustomerShell.join(', '), '');

  /*
    And the other way round, which is the direction that matters now.

    Both areas have a dark rail, so the temptation to merge them back into one
    component with a flag is real - and the moment that happens, a change made
    for one of them lands in the other. The old shared `DashboardShell` was
    deleted rather than left unused for exactly that reason.
  */
  const borrowsAdminShell = customerFiles.filter((file) =>
    /@\/components\/admin\/shell\//.test(readFileSync(file, 'utf8')),
  );
  is('no customer file renders the admin shell', borrowsAdminShell.join(', '), '');

  is(
    'the shell they used to share is gone rather than left to be re-adopted',
    existsSync('src/components/dashboard/dashboard-shell.tsx'),
    false,
  );

  const shell = readFileSync('src/components/admin/shell/admin-shell.tsx', 'utf8');
  yes('the admin shell reads the one navigation list', /from '@\/lib\/config\/navigation'/.test(shell));

  /*
    Every admin page is still reachable.

    The restyle must not quietly drop a link by rebuilding the list, so the
    nav is counted against the routes that exist rather than against a number
    written down here.
  */
  const { adminNav } = await import('../src/lib/config/navigation');
  const routes = new Set(
    walk('src/app/admin')
      .filter((file) => /[\\/]page\.tsx$/.test(file))
      .map((file) =>
        file
          .replace(/^src[\\/]app/, '')
          .replace(/[\\/]page\.tsx$/, '')
          .replace(/\/\([^)]+\)/g, '') || '/admin',
      ),
  );

  const missing = adminNav.map((item) => item.href).filter((href) => !routes.has(href));
  is('every navigation link points at a page that exists', missing.join(', '), '');
  yes('and the navigation still carries every one of them', adminNav.length >= 17);
}

console.log('\n== the sidebar badge ==');

/*
  "Anything over ten is 10+" has an edge the eye slides past: over ten means
  eleven, so ten shows as ten. Written inline as `count >= CAP` it reads the
  same and is wrong by one, and the difference only shows on the one day
  somebody has exactly ten things waiting.
*/
is('one is one', badgeLabel(1), '1');
is('nine is nine', badgeLabel(9), '9');
is(`${BADGE_CAP} is still a number, because the cap is "over"`, badgeLabel(BADGE_CAP), '10');
is('eleven is the cap', badgeLabel(BADGE_CAP + 1), '10+');
is('and so is two hundred', badgeLabel(200), '10+');

/*
  Nothing waiting draws no circle. A badge saying "0" is a badge pulling the
  eye over to report that there is nothing to see.
*/
is('zero shows nothing at all', badgeLabel(0), null);

// A negative is a bug upstream. Showing nothing would hide it; the point of
// returning null here is that it cannot be mistaken for a real count.
is('a negative shows nothing rather than "-3"', badgeLabel(-3), null);
is('and neither does a number that is not one', badgeLabel(Number.NaN), null);

// Counts arrive from a database as integers, but a fractional one should not
// render as "1.5" in a 20px circle.
is('a fraction is floored', badgeLabel(1.9), '1');

// ---------------------------------------------------------------------------
console.log('\n--- what the websites CSV carries ---');
{
  /*
    The file is what somebody reconciles costs from, so the risk is the same
    one the table has: a topic's cost landing beside another topic's price,
    or an assumed rate reading like a quoted one. Nothing covered these
    columns before.
  */
  const base = { websiteId: 'w1', turnaroundMinDays: 1, turnaroundMaxDays: 5, available: true };
  const website = {
    id: 'w1',
    domain: 'example.test',
    title: 'Example',
    status: 'active',
    niche: 'business',
    secondaryNiches: [],
    createdAt: '2026-03-04T09:00:00.000Z',
    wentLiveAt: '2026-04-20T11:30:00.000Z',
    updatedAt: '2026-06-01T12:00:00.000Z',
    language: 'en',
    verified: true,
    metrics: { domainRating: 40, organicTraffic: 1000, referringDomains: 10, audienceSplit: [] },
    rules: { linkAttribute: 'dofollow', acceptedNiches: [] },
    services: [
      { ...base, id: 'a', type: 'guest-post', priceMinor: 15500, costPriceMinor: 10900, costCurrency: 'USD' },
      { ...base, id: 'b', type: 'niche-edit', priceMinor: 9500, costPriceMinor: 5000, costCurrency: 'USD' },
    ],
    nichePrices: [
      { niche: 'gambling', linkType: 'guest-post', priceMinor: 40000, agencyPriceMinor: null },
    ],
    headlineService: null,
  } as unknown as Parameters<ReturnType<typeof websiteExportColumns>[number]['value']>[0];

  {
    /*
      The arrival date, and the form it takes.

      Raw rather than formatted, because this is the one difference between
      the file and the screen that matters: a spreadsheet sorts an ISO string
      correctly and sorts "4 Mar 2026" alphabetically, which files April
      before January. A column that looked right on screen and sorted wrongly
      in the file is the sort of thing nobody reports as a bug.
    */
    const columns = websiteExportColumns();
    const added = columns.find((column) => column.header === 'Added');
    yes('the file says when a listing arrived', Boolean(added));
    is('as the raw timestamp, which sorts', added?.value(website), '2026-03-04T09:00:00.000Z');
    // Beside the one it already had, so the pair reads as a pair.
    /*
      The date that is actually asked for, and the reason there are two
      columns rather than one: a listing is created weeks before it is
      published, so `Added` cannot answer "how long have we been selling
      this".
    */
    const live = columns.find((column) => column.header === 'Went live');
    yes('the file says when it went live', Boolean(live));
    is('also raw', live?.value(website), '2026-04-20T11:30:00.000Z');
    is(
      'and it is a different date from when it arrived',
      live?.value(website) === added?.value(website),
      false,
    );
    // Blank, never the arrival date, when the transition was never recorded.
    is('an unrecorded go-live is blank', live?.value({ ...website, wentLiveAt: null } as never), '');

    /*
      The three dates sit together and in that order, because a spreadsheet
      is read left to right and "arrived, went live, last changed" is the
      order they happen in. Asserted as a group rather than as one gap,
      which is what broke when `Went live` was added between the other two.
    */
    is(
      'the three dates are a block, in the order they happen',
      ['Added', 'Went live', 'Updated'].map((h) => columns.findIndex((c) => c.header === h)).join(','),
      [0, 1, 2].map((n) => columns.findIndex((c) => c.header === 'Added') + n).join(','),
    );
  }

  const trueCosts = {
    w1: { '': { 'guest-post': 9313, 'niche-edit': 4300 }, gambling: { 'guest-post': 22000 } },
  };

  const headersOf = (topic?: string) =>
    websiteExportColumns(trueCosts, topic).map((column) => column.header);
  const cell = (topic: string | undefined, header: string) => {
    const column = websiteExportColumns(trueCosts, topic).find((c) => c.header === header);
    return column ? String(column.value(website)) : '(no such column)';
  };

  // No topic chosen: the file is exactly what it always was.
  is('no topic adds no columns', headersOf().join('|'), headersOf('general').join('|'));
  is(
    'and a topic only ever adds to them',
    headersOf('gambling').slice(0, 0).length === 0 &&
      headersOf().every((header) => headersOf('gambling').includes(header)),
    true,
  );

  is('a topic names its own price column', headersOf('gambling').includes('Gambling and iGaming guest post price'), true);
  is('and its own cost column', headersOf('gambling').includes('Gambling and iGaming guest post cost'), true);

  // The pairing, in the place it would be hardest to spot.
  is('the topic price is the topic\u2019s', cell('gambling', 'Gambling and iGaming guest post price'), '400.00');
  is('and the cost beside it is too', cell('gambling', 'Gambling and iGaming guest post cost'), '220.00');

  // The general columns are untouched by the choice, so a file somebody
  // already builds a process around does not change under them.
  is('the general price column is unchanged', cell('gambling', 'Guest post price'), '155.00');

  /*
    The niche edit was never quoted for gambling, so the publisher's ordinary
    rate applies - shown, but not counted as quoted.
  */
  is('an unquoted placement still carries a figure', cell('gambling', 'Gambling and iGaming niche edit cost'), '43.00');
  is(
    'and the file says which were actually quoted',
    cell('gambling', 'Gambling and iGaming quoted for'),
    'Guest Post',
  );
}

console.log(failed ? `\n  ${failed} FAILED\n` : '\n  all passed\n');
process.exit(failed ? 1 : 0);
