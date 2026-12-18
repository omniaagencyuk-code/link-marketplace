import { readMoney } from '@/lib/publishers/rules';
import type { SubmissionCurrency } from '@/lib/publishers/options';

/**
 * What a line of a buying order is, and what it takes to be one.
 *
 * An order here is placements we are buying from webmasters: a domain, what
 * they charge, who to write to. It is deliberately not a Press Parrot
 * `order` - those are a customer's, they are priced from the marketplace and
 * they are paid through Stripe. This one is the other side of the business
 * and touches neither.
 *
 * Rows arrive from a CSV somebody pasted together or from a form somebody
 * filled in, and either way the address on them reaches a real webmaster
 * with a price attached. So nothing is inferred and nothing is defaulted:
 * every refusal below is a row that would otherwise have become an email.
 *
 * Pure. No database, no network, no clock - the arrangement
 * `publishers/rules.ts` and `sourcing/offers.ts` already have, so what is
 * accepted can be checked by calling a function.
 */

/** A row we would not take, and why - in the words somebody has to act on. */
export interface RejectedRow {
  /** Where it was in the file, so an error names a row rather than a count. */
  row: number;
  domain: string;
  because: string;
}

export interface OrderLine {
  row: number;
  domain: string;
  contactEmail: string;
  /** What the webmaster charges, in their currency. Never converted. */
  costMinor: number;
  costCurrency: SubmissionCurrency;
  /** What we charge for it, where that has been decided. */
  sellMinor: number | null;
  sellCurrency: SubmissionCurrency | null;
  anchor: string | null;
  targetUrl: string | null;
  notes: string | null;
}

export interface OrderLineInput {
  domain?: string | null;
  contactEmail?: string | null;
  cost?: string | null;
  sell?: string | null;
  anchor?: string | null;
  targetUrl?: string | null;
  notes?: string | null;
}

const text = (value: string | null | undefined): string => (value ?? '').trim();

/**
 * A domain, as a domain rather than as whatever was pasted.
 *
 * A URL, a `www.`, a trailing slash and a capital letter are all the same
 * site, and a file that mixes them would otherwise order from one publisher
 * three times. Deliberately not a validator: anything that still has a dot
 * and no spaces is taken, because refusing an unusual TLD is how a real
 * publisher gets dropped from an order.
 */
export function readDomain(raw: string | null | undefined): string | null {
  let value = text(raw).toLowerCase();
  if (!value) return null;

  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  value = value.replace(/^www\./, '');
  value = value.split(/[/?#]/)[0] ?? '';
  value = value.replace(/\.+$/, '');

  if (!value.includes('.') || /\s/.test(value)) return null;
  return value;
}

/**
 * An address we are willing to send to.
 *
 * One `@`, something either side, a dot in the domain and no whitespace.
 * Stricter than the column on `outbound_emails`, which only asks for an `@`
 * past the first character, because a row here was typed or pasted rather
 * than read out of a reply somebody actually sent us.
 */
export function readEmail(raw: string | null | undefined): string | null {
  const value = text(raw).toLowerCase();
  if (!value || /\s/.test(value)) return null;

  const at = value.indexOf('@');
  if (at < 1 || at !== value.lastIndexOf('@')) return null;

  const domain = value.slice(at + 1);
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return null;
  return value;
}

/**
 * One row, accepted or refused.
 *
 * The rule worth naming is the currency. `readMoney` reads it out of the
 * text - "$150", "150 GBP" - and a figure that names none is refused rather
 * than assumed, because a number stored without knowing its currency becomes
 * a cost we never agreed to. That is the rule `publishers/rules.ts` was
 * written around and the reason 0019 never converts a stored cost; a file of
 * bare numbers is a file somebody has to say the currency for.
 */
export function readLine(input: OrderLineInput, row: number): { ok: true; line: OrderLine } | { ok: false; rejected: RejectedRow } {
  const domain = readDomain(input.domain);
  const refuse = (because: string) => ({
    ok: false as const,
    rejected: { row, domain: domain ?? text(input.domain), because },
  });

  if (!domain) return refuse('No domain that reads like one.');

  const contactEmail = readEmail(input.contactEmail);
  if (!contactEmail) return refuse('No email address to send to.');

  const rawCost = text(input.cost);
  if (!rawCost) return refuse('No cost. A line we are buying has a price on it.');

  const cost = readMoney(rawCost);
  if (!cost) return refuse(`"${rawCost}" does not read as a price.`);
  if (!cost.currency) {
    return refuse(`"${rawCost}" names no currency. Write it as $150, 150 USD or similar.`);
  }
  if (cost.minor <= 0) return refuse('A cost of nothing is not a cost.');

  const rawSell = text(input.sell);
  let sellMinor: number | null = null;
  let sellCurrency: SubmissionCurrency | null = null;

  if (rawSell) {
    const sell = readMoney(rawSell);
    if (!sell) return refuse(`"${rawSell}" does not read as a price.`);
    // The same rule as the cost: an unlabelled sell price is a figure we
    // cannot put beside a cost and call the difference a margin.
    if (!sell.currency) {
      return refuse(`"${rawSell}" names no currency. Write it as $300, 300 USD or similar.`);
    }
    if (sell.minor <= 0) return refuse('A sell price of nothing is not a price.');
    sellMinor = sell.minor;
    sellCurrency = sell.currency;
  }

  return {
    ok: true,
    line: {
      row,
      domain,
      contactEmail,
      costMinor: cost.minor,
      costCurrency: cost.currency,
      sellMinor,
      sellCurrency,
      anchor: text(input.anchor) || null,
      targetUrl: text(input.targetUrl) || null,
      notes: text(input.notes) || null,
    },
  };
}

export interface ReadOrder {
  lines: OrderLine[];
  rejected: RejectedRow[];
  /** Domains appearing more than once, which is usually a paste gone wrong. */
  repeated: string[];
}

/**
 * A whole file or form, read.
 *
 * Refused rows are kept rather than dropped: a file of two hundred lines
 * where eleven were silently ignored is a file somebody ships believing it
 * ordered two hundred placements.
 *
 * Repeats are reported and not refused. Two lines on one domain is usually a
 * duplicated paste, and occasionally two genuine placements on one site -
 * which is a thing a person can tell and this cannot.
 */
export function readOrder(rows: OrderLineInput[]): ReadOrder {
  const lines: OrderLine[] = [];
  const rejected: RejectedRow[] = [];

  rows.forEach((input, index) => {
    // One-based, and counting the header, so the number matches what the
    // spreadsheet shows the person looking at the same file.
    const verdict = readLine(input, index + 2);
    if (verdict.ok) lines.push(verdict.line);
    else rejected.push(verdict.rejected);
  });

  const seen = new Map<string, number>();
  for (const line of lines) seen.set(line.domain, (seen.get(line.domain) ?? 0) + 1);

  return {
    lines,
    rejected,
    repeated: [...seen.entries()].filter(([, count]) => count > 1).map(([domain]) => domain),
  };
}
