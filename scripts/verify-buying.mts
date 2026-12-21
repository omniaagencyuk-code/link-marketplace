/**
 * The buying order builder: what a row has to carry, and what the arithmetic
 * is allowed to claim.
 *
 * Both halves cost money in opposite directions. A row refused is a
 * placement we did not buy and nobody was told about; a row accepted is an
 * email to a real webmaster with a price on it, from an address somebody
 * pasted into a spreadsheet. So the refusals are asserted one at a time, in
 * the words they come back with.
 *
 * The arithmetic has one rule that looks like pedantry and is not: a stored
 * cost is never converted, because 0019 and 0098 both refuse to mix
 * currencies in a figure somebody budgets against. The margin is converted -
 * a subtraction needs one currency - and it is withheld rather than guessed
 * whenever either side is incomplete.
 *
 * No key, no database, no network.
 */
import { readDomain, readEmail, readLine, readOrder } from '../src/lib/buying/order-lines';
import { orderTotals } from '../src/lib/buying/totals';
import { mapHeaders, missingColumns, rowsToInputs } from '../src/lib/buying/order-csv';

let failed = 0;
const ok = (label: string) => console.log(`  PASS  ${label}`);
const bad = (label: string, detail?: string) => {
  failed += 1;
  console.log(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`);
};
const is = (label: string, actual: unknown, expected: unknown) =>
  actual === expected ? ok(label) : bad(label, `expected ${String(expected)}, got ${String(actual)}`);
const yes = (label: string, actual: boolean) => is(label, actual, true);

const row = (over: Record<string, string> = {}) => ({
  domain: 'Example.com',
  contactEmail: 'editor@example.com',
  cost: '$150',
  ...over,
});
const read = (over: Record<string, string> = {}) => readLine(row(over), 2);
const why = (over: Record<string, string> = {}) => {
  const verdict = read(over);
  return verdict.ok ? null : verdict.rejected.because;
};

console.log('\n--- a domain is a domain, however it was pasted ---');
{
  is('a plain one', readDomain('example.com'), 'example.com');
  is('a URL', readDomain('https://example.com/some/page?x=1'), 'example.com');
  is('a www', readDomain('WWW.Example.com'), 'example.com');
  is('a trailing slash', readDomain('example.com/'), 'example.com');
  is('and a trailing dot', readDomain('example.com.'), 'example.com');
  /*
    All four of those are one site. A file that mixes them would order from
    one publisher four times and send them four emails.
  */
  const forms = ['example.com', 'https://www.example.com/', 'EXAMPLE.com', 'example.com.'];
  is('every form reads as the same site', new Set(forms.map(readDomain)).size, 1);

  is('nothing is nothing', readDomain(''), null);
  is('a bare word is not a domain', readDomain('example'), null);
  is('nor is a sentence', readDomain('ask me for the url'), null);
  // Deliberately permissive: refusing an unusual TLD drops a real publisher.
  is('an unusual TLD is still a domain', readDomain('news.example.co.za'), 'news.example.co.za');
}

console.log('\n--- an address we are willing to send to ---');
{
  is('an ordinary one', readEmail('Editor@Example.com'), 'editor@example.com');
  is('no at sign', readEmail('editor.example.com'), null);
  is('two at signs', readEmail('a@b@example.com'), null);
  is('nothing before the at', readEmail('@example.com'), null);
  is('no dot after it', readEmail('editor@localhost'), null);
  is('a space in it', readEmail('editor @example.com'), null);
  is('and nothing at all', readEmail(''), null);
}

console.log('\n--- what a row has to carry ---');
{
  const good = read();
  yes('an ordinary row is taken', good.ok);
  is('with the cost in minor units', good.ok ? good.line.costMinor : null, 15000);
  is('and the currency the text named', good.ok ? good.line.costCurrency : null, 'USD');
  is('the domain normalised', good.ok ? good.line.domain : null, 'example.com');

  is('no domain', why({ domain: '' }), 'No domain that reads like one.');
  is('no address', why({ contactEmail: '' }), 'No email address to send to.');
  is('no cost', why({ cost: '' }), 'No cost. A line we are buying has a price on it.');

  /*
    The rule the whole pair of columns exists for. A bare number is refused
    rather than assumed, because a number stored without its currency becomes
    a cost we never agreed to - the same reason 0019 never converts one.
  */
  yes('a bare number names no currency', (why({ cost: '150' }) ?? '').includes('names no currency'));
  yes('and says how to write it', (why({ cost: '150' }) ?? '').includes('150 USD'));
  is('a free placement is not a cost', why({ cost: '$0' }), 'A cost of nothing is not a cost.');
  yes('and nor is a word', (why({ cost: 'ask them' }) ?? '').includes('does not read as a price'));

  // Currency read from a symbol or a code, either way round.
  is('a symbol', read({ cost: '£180.50' }).ok ? (read({ cost: '£180.50' }) as { line: { costCurrency: string } }).line.costCurrency : null, 'GBP');
  is('a code', read({ cost: '200 eur' }).ok ? (read({ cost: '200 eur' }) as { line: { costCurrency: string } }).line.costCurrency : null, 'EUR');
  // Pence kept: a publisher who quoted 180.50 is not owed 181.
  is('and the pence are kept', read({ cost: '£180.50' }).ok ? (read({ cost: '£180.50' }) as { line: { costMinor: number } }).line.costMinor : null, 18050);

  // A sell price is optional, and held to the same rule when present.
  is('no sell price is allowed', read().ok ? (read() as { line: { sellMinor: number | null } }).line.sellMinor : 0, null);
  yes('an unlabelled sell price is refused', (why({ sell: '300' }) ?? '').includes('names no currency'));
  is('a labelled one is taken', read({ sell: '$300' }).ok ? (read({ sell: '$300' }) as { line: { sellMinor: number } }).line.sellMinor : null, 30000);
}

console.log('\n--- a file, read whole ---');
{
  const file = readOrder([
    { domain: 'one.example', contactEmail: 'a@one.example', cost: '$100' },
    { domain: '', contactEmail: 'b@two.example', cost: '$100' },
    { domain: 'three.example', contactEmail: 'c@three.example', cost: '100' },
    { domain: 'https://www.one.example/', contactEmail: 'a@one.example', cost: '$120' },
  ]);

  is('the good rows are kept', file.lines.length, 2);
  is('and the bad ones are not silently dropped', file.rejected.length, 2);
  /*
    The row number counts the header, so it matches what the spreadsheet
    shows the person looking at the same file. An error naming row 2 when
    the screen says row 3 is an error somebody cannot act on.
  */
  is('a refusal names its row', file.rejected[0]?.row, 3);
  is('and the next one', file.rejected[1]?.row, 4);

  // Reported, not refused: two placements on one site is a real thing.
  is('a repeated domain is reported', file.repeated.length, 1);
  is('by name', file.repeated[0], 'one.example');
  yes('and both lines are still there', file.lines.filter((l) => l.domain === 'one.example').length === 2);

  is('an empty file reads as empty', readOrder([]).lines.length, 0);
}

console.log('\n--- what the totals may claim ---');
{
  const rates = new Map([['USD', 1], ['GBP', 1.25], ['EUR', 1.1]]);
  const line = (cost: number, costCurrency: string, sell?: number, sellCurrency?: string) =>
    ({
      row: 2, domain: 'x.example', contactEmail: 'a@x.example',
      costMinor: cost, costCurrency, sellMinor: sell ?? null, sellCurrency: sellCurrency ?? null,
      anchor: null, targetUrl: null, notes: null,
    }) as never;

  const simple = orderTotals([line(10000, 'USD', 20000, 'USD'), line(5000, 'USD', 10000, 'USD')], rates);
  is('cost totals per currency', simple.costByCurrency.USD, 15000);
  is('sell too', simple.sellByCurrency.USD, 30000);
  is('the margin is the difference', simple.marginInBase, 15000);
  is('and the percentage is over sell', simple.marginPct, 50);

  /*
    Two currencies stay two numbers. 0098 refuses a median across currencies
    for the same reason: added together they are a figure nobody quoted.
  */
  const mixed = orderTotals([line(10000, 'USD', 20000, 'USD'), line(8000, 'GBP', 16000, 'GBP')], rates);
  is('a mixed order keeps the dollars apart', mixed.costByCurrency.USD, 10000);
  is('and the pounds', mixed.costByCurrency.GBP, 8000);
  // Converted only for the margin, which is a subtraction and needs one unit.
  is('the base cost is converted', mixed.costInBase, 10000 + 8000 * 1.25);
  is('and the margin with it', mixed.marginInBase, (20000 + 16000 * 1.25) - (10000 + 8000 * 1.25));

  /*
    Withheld rather than guessed. An order half of which has no sell price
    would otherwise report the whole cost against half the revenue and read
    as a loss.
  */
  const partly = orderTotals([line(10000, 'USD', 20000, 'USD'), line(5000, 'USD')], rates);
  is('an unpriced line withholds the margin', partly.marginInBase, null);
  is('and the percentage with it', partly.marginPct, null);
  is('while the costs are still counted', partly.costByCurrency.USD, 15000);
  is('and the priced lines are counted', partly.priced, 1);

  // A currency with no rate is named, and contributes nothing rather than zero.
  const exotic = orderTotals([line(10000, 'USD', 20000, 'USD'), line(90000, 'JPY' as never, 180000, 'JPY' as never)], rates);
  is('an unconvertible currency is named', exotic.unconverted[0], 'JPY');
  is('it is kept out of the base total', exotic.costInBase, 10000);
  is('and the margin is withheld', exotic.marginInBase, null);
  is('while its own currency still totals', exotic.costByCurrency.JPY, 90000);

  /*
    One side unconvertible, not both.

    The first version of this put JPY on the cost and the sell of one line,
    so either half of the guard could be deleted and the other still
    reported it - and a mutation that removed the cost's did not fail a
    single assertion. A line priced in a currency we have a rate for, bought
    in one we do not, is the case that tells them apart.
  */
  const oddCost = orderTotals([line(90000, 'JPY' as never, 20000, 'USD')], rates);
  is('an unconvertible cost is named', oddCost.unconverted[0], 'JPY');
  is('and keeps the base cost empty', oddCost.costInBase, null);
  is('while the sell still converts', oddCost.sellInBase, 20000);
  is('and the margin is withheld', oddCost.marginInBase, null);

  const oddSell = orderTotals([line(10000, 'USD', 180000, 'JPY' as never)], rates);
  is('an unconvertible sell is named too', oddSell.unconverted[0], 'JPY');
  is('the cost still converts', oddSell.costInBase, 10000);
  is('and that margin is withheld as well', oddSell.marginInBase, null);

  const empty = orderTotals([], rates);
  is('an empty order has no margin', empty.marginInBase, null);
  is('and no cost', empty.costInBase, null);
}

console.log('\n--- reading somebody else\u2019s spreadsheet ---');
{
  const columnsOf = (headers: string[]) => mapHeaders(headers).map((entry) => entry.column);

  // The headings people actually use, rather than the ones we would ask for.
  is('a plain set maps', columnsOf(['Domain', 'Email', 'Cost']).join(','), 'domain,contactEmail,cost');
  is(
    'and so do their synonyms',
    columnsOf(['Site', 'Webmaster', 'We pay', 'Client price']).join(','),
    'domain,contactEmail,cost,sell',
  );
  // Punctuation and case differ far more often than the word does.
  is('punctuation is ignored', columnsOf(['contact_email']).join(','), 'contactEmail');
  /*
    A two-word alias is where that actually bites. `contact_email` survives
    with the underscore merely stripped, because "contactemail" still
    contains "contact" and the loose pass rescues it - so it proves nothing
    on its own. "clientprice" contains no alias at all, and lands nowhere.
  */
  is('including between two words', columnsOf(['client_price']).join(','), 'sell');
  is('and case', columnsOf(['DOMAIN']).join(','), 'domain');

  /*
    Exact before loose, so "Cost" takes the cost column whichever side of
    "Cost currency" it sits on. Written the obvious way - one pass, first
    match wins - the heading that merely contains the word gets there first
    when it appears first, and every price lands in the wrong column.
  */
  is(
    'an exact heading beats one that merely contains it',
    columnsOf(['Cost currency', 'Cost']).join(','),
    ',cost',
  );
  is('whichever order they appear in', columnsOf(['Cost', 'Cost currency']).join(','), 'cost,');

  // Claimed once: the second cannot silently overwrite the first.
  is('two costs do not both win', columnsOf(['Cost', 'Price']).join(','), 'cost,');
  is('an unknown heading is ignored', columnsOf(['Domain', 'Invoice ref']).join(','), 'domain,');

  /*
    Asked before any row is read. A file with no cost column otherwise
    produces one refusal per row saying "no cost" - two hundred of them,
    each true and none of them the actual problem.
  */
  is('a file with everything needed is ready', missingColumns(mapHeaders(['Domain', 'Email', 'Cost'])).length, 0);
  is(
    'and one without a cost column says so once',
    missingColumns(mapHeaders(['Domain', 'Email'])).join(','),
    'cost',
  );
  is(
    'naming each thing it is missing',
    missingColumns(mapHeaders(['Notes'])).join(','),
    'domain,contactEmail,cost',
  );
  // A sell price is optional, so its absence is not a reason to refuse a file.
  is('a missing sell column is not missing', missingColumns(mapHeaders(['Domain', 'Email', 'Cost'])).join(','), '');

  // Rows come through under the right field, ignoring the columns we skipped.
  const headers = ['Site', 'Email', 'We pay', 'Invoice ref'];
  const inputs = rowsToInputs(mapHeaders(headers), [
    { Site: 'one.example', Email: 'a@one.example', 'We pay': '$150', 'Invoice ref': 'X-1' },
  ]);
  is('a row arrives under the mapped fields', inputs[0]?.domain, 'one.example');
  is('with its price', inputs[0]?.cost, '$150');
  is('and the ignored column is not carried', 'Invoice ref' in (inputs[0] ?? {}), false);
}

console.log(failed ? `\n  ${failed} FAILED\n` : '\n  all passed\n');
process.exit(failed ? 1 : 0);
