import type { OrderLineInput } from '@/lib/buying/order-lines';

/**
 * Turning somebody's spreadsheet into order lines.
 *
 * The file is whatever they already keep - a column order nobody agreed, a
 * header that says "URL" or "Site" or "Domain", prices with symbols in them.
 * Refusing a file for its headings would mean every order starts by editing
 * a spreadsheet, so the headings are matched rather than demanded.
 *
 * What is not guessed is the data. `readLine` still decides whether a row is
 * usable and still refuses a price naming no currency; this only works out
 * which column was meant to be which, and says so, so a mis-mapped column is
 * visible before anything is saved rather than discovered in an email.
 *
 * Pure: a list of headers and a list of rows in, a mapping and lines out.
 */

/** The fields a line can be built from, and what a heading might call them. */
export const ORDER_COLUMNS = {
  domain: ['domain', 'site', 'website', 'url', 'link', 'publisher'],
  contactEmail: ['contact email', 'email', 'contact', 'webmaster', 'webmaster email', 'address'],
  cost: ['cost', 'price', 'cost price', 'we pay', 'buy price', 'publisher price', 'amount'],
  sell: ['sell', 'sell price', 'client price', 'charge', 'retail', 'rrp'],
  anchor: ['anchor', 'anchor text', 'keyword'],
  targetUrl: ['target', 'target url', 'destination', 'landing page', 'client url'],
  notes: ['notes', 'note', 'comment', 'comments'],
} as const satisfies Record<keyof OrderLineInput, readonly string[]>;

export type OrderColumn = keyof typeof ORDER_COLUMNS;

/** Headings differ by punctuation and case far more often than by word. */
function canonical(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface HeaderMapping {
  header: string;
  /** Null where nothing matched, which is a column we will ignore. */
  column: OrderColumn | null;
}

/**
 * Which heading feeds which field.
 *
 * Exact matches first, then headings that merely contain an alias, so
 * "Cost" wins the cost column over "Cost currency" whichever order they
 * appear in. Each field is claimed once: two columns cannot both be the
 * cost, and the second is left unmapped and visible rather than silently
 * overwriting the first.
 */
export function mapHeaders(headers: readonly string[]): HeaderMapping[] {
  const mapping: HeaderMapping[] = headers.map((header) => ({ header, column: null }));
  const taken = new Set<OrderColumn>();
  const entries = Object.entries(ORDER_COLUMNS) as [OrderColumn, readonly string[]][];

  const claim = (index: number, column: OrderColumn) => {
    mapping[index] = { header: headers[index] as string, column };
    taken.add(column);
  };

  headers.forEach((header, index) => {
    const name = canonical(header);
    const exact = entries.find(([column, aliases]) => !taken.has(column) && aliases.includes(name));
    if (exact) claim(index, exact[0]);
  });

  headers.forEach((header, index) => {
    if (mapping[index]?.column) return;
    const name = canonical(header);
    if (!name) return;
    const loose = entries.find(
      ([column, aliases]) => !taken.has(column) && aliases.some((alias) => name.includes(alias)),
    );
    if (loose) claim(index, loose[0]);
  });

  return mapping;
}

/** The fields a line cannot be built without. */
export const REQUIRED_COLUMNS: OrderColumn[] = ['domain', 'contactEmail', 'cost'];

/**
 * What is missing before a file can be read at all.
 *
 * Asked before any row is parsed, because a file with no cost column
 * produces one refusal per row saying "no cost" - two hundred of them, each
 * true and none of them the actual problem.
 */
export function missingColumns(mapping: readonly HeaderMapping[]): OrderColumn[] {
  const found = new Set(mapping.map((entry) => entry.column).filter(Boolean) as OrderColumn[]);
  return REQUIRED_COLUMNS.filter((column) => !found.has(column));
}

/** The rows of a file as line inputs, in the order they appeared. */
export function rowsToInputs(
  mapping: readonly HeaderMapping[],
  rows: readonly Record<string, string>[],
): OrderLineInput[] {
  return rows.map((row) => {
    const input: OrderLineInput = {};
    for (const { header, column } of mapping) {
      if (!column) continue;
      input[column] = row[header] ?? '';
    }
    return input;
  });
}
