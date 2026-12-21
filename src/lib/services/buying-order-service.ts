import { getAdminScopedClient } from '@/lib/supabase/server';
import { isSupabaseEnabled } from '@/lib/supabase/config';
import { fxService } from '@/lib/services/fx-service';
import { orderTotals, type OrderTotals } from '@/lib/buying/totals';
import type { OrderLine } from '@/lib/buying/order-lines';

/**
 * Reading and writing the orders we are placing with webmasters.
 *
 * The deciding is all in `lib/buying` and reads nothing: what a row has to
 * carry, what the totals may claim, which heading means which column. This
 * is the half that talks to the database, and it holds no rules of its own -
 * so a figure on the screen and a figure in the file come from one place.
 *
 * Nothing here sends anything. `confirm` moves a status and records who did
 * it, which is what the emails will later be released by; the sending, the
 * templates and the suppression check are not built yet and the approval
 * gate `outbound_emails` has will be copied when they are.
 */

export interface BuyingOrderSummary {
  id: string;
  name: string;
  status: 'draft' | 'confirmed' | 'cancelled';
  notes: string | null;
  createdBy: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  createdAt: string;
  /** How many placements are on it, counted in the database. */
  lines: number;
}

export interface BuyingOrder extends BuyingOrderSummary {
  orderLines: OrderLine[];
  totals: OrderTotals;
}

/** Where a line came from, which every line carries. */
export interface LineSource {
  source: 'csv' | 'manual';
  file?: string | null;
  /** The row in that file, counting the header. */
  row?: number | null;
}

const ORDER_COLUMNS =
  'id, name, status, notes, created_by, confirmed_by, confirmed_at, created_at';

type Row = Record<string, unknown>;

function toSummary(row: Row, lines: number): BuyingOrderSummary {
  return {
    id: String(row.id),
    name: String(row.name),
    status: (row.status as BuyingOrderSummary['status']) ?? 'draft',
    notes: (row.notes as string | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
    confirmedBy: (row.confirmed_by as string | null) ?? null,
    confirmedAt: (row.confirmed_at as string | null) ?? null,
    createdAt: String(row.created_at),
    lines,
  };
}

function toLine(row: Row): OrderLine {
  return {
    // The row in the file it came from, where it came from one. A line typed
    // by hand has no row number and says so rather than claiming row 0.
    row: Number(row.source_row ?? 0),
    domain: String(row.domain),
    contactEmail: String(row.contact_email),
    costMinor: Number(row.cost_minor),
    costCurrency: String(row.cost_currency) as OrderLine['costCurrency'],
    sellMinor: row.sell_minor == null ? null : Number(row.sell_minor),
    sellCurrency: (row.sell_currency as OrderLine['sellCurrency']) ?? null,
    anchor: (row.anchor as string | null) ?? null,
    targetUrl: (row.target_url as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
  };
}

export const buyingOrderService = {
  async list(): Promise<BuyingOrderSummary[]> {
    if (!isSupabaseEnabled()) return [];
    const supabase = getAdminScopedClient();

    /*
      The line count comes back with the order rather than from a second read
      per row. `buying_order_lines(count)` is one join, where a list of twenty
      orders would otherwise be twenty-one round trips - the mistake 0093 took
      out of the niche directory and 0057 out of the publisher inbox.
    */
    const { data, error } = await supabase
      .from('buying_orders')
      .select(`${ORDER_COLUMNS}, buying_order_lines(count)`)
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) throw new Error(`Could not read the orders: ${error.message}`);

    return ((data ?? []) as Row[]).map((row) => {
      const counted = row.buying_order_lines as { count: number }[] | null;
      return toSummary(row, Number(counted?.[0]?.count ?? 0));
    });
  },

  async get(id: string): Promise<BuyingOrder | null> {
    if (!isSupabaseEnabled()) return null;
    const supabase = getAdminScopedClient();

    const { data, error } = await supabase
      .from('buying_orders')
      .select(ORDER_COLUMNS)
      .eq('id', id)
      .maybeSingle();

    if (error) throw new Error(`Could not read the order: ${error.message}`);
    if (!data) return null;

    const { data: lineRows, error: lineError } = await supabase
      .from('buying_order_lines')
      .select('domain, contact_email, cost_minor, cost_currency, sell_minor, sell_currency, anchor, target_url, notes, source_row')
      // The order they were added in, which for a file is the order of the
      // file - so a line can be found beside the row it came from.
      .eq('order_id', id)
      .order('created_at', { ascending: true })
      .order('source_row', { ascending: true, nullsFirst: false });

    if (lineError) throw new Error(`Could not read the order's lines: ${lineError.message}`);

    const orderLines = ((lineRows ?? []) as Row[]).map(toLine);

    /*
      Rates fetched here and handed to `orderTotals`, which takes them as an
      argument - the arrangement `rankOffers` has. The arithmetic stays
      checkable without a database, and this stays the only place that
      decides how old a rate may be.
    */
    const rates = await fxService.rateMap().catch(() => new Map<string, number>());

    return {
      ...toSummary(data as Row, orderLines.length),
      orderLines,
      totals: orderTotals(orderLines, rates),
    };
  },

  async create(name: string, by?: string): Promise<string> {
    const supabase = getAdminScopedClient();
    const { data, error } = await supabase
      .from('buying_orders')
      .insert({ name: name.trim(), created_by: by ?? null })
      .select('id')
      .single();

    if (error) throw new Error(`Could not start the order: ${error.message}`);
    return String((data as Row).id);
  },

  /**
   * Add lines that have already been read.
   *
   * Takes `OrderLine`s rather than raw input: deciding what is usable is
   * `readLine`'s job and doing it here as well would be a second copy of the
   * rule, which is how the screen and the file come to disagree about which
   * rows were taken.
   */
  async addLines(orderId: string, lines: readonly OrderLine[], from: LineSource): Promise<number> {
    if (lines.length === 0) return 0;
    const supabase = getAdminScopedClient();

    const { error } = await supabase.from('buying_order_lines').insert(
      lines.map((line) => ({
        order_id: orderId,
        domain: line.domain,
        contact_email: line.contactEmail,
        cost_minor: line.costMinor,
        cost_currency: line.costCurrency,
        sell_minor: line.sellMinor,
        sell_currency: line.sellCurrency,
        anchor: line.anchor,
        target_url: line.targetUrl,
        notes: line.notes,
        source: from.source,
        source_file: from.source === 'csv' ? (from.file ?? null) : null,
        // The number the spreadsheet shows, carried from the parse rather
        // than recounted here, so the two cannot drift.
        source_row: from.source === 'csv' ? line.row : null,
      })),
    );

    if (error) throw new Error(`Could not add the lines: ${error.message}`);
    return lines.length;
  },

  async removeLine(orderId: string, domain: string): Promise<void> {
    const supabase = getAdminScopedClient();
    const { error } = await supabase
      .from('buying_order_lines')
      .delete()
      .eq('order_id', orderId)
      .eq('domain', domain);
    if (error) throw new Error(`Could not remove the line: ${error.message}`);
  },

  /**
   * Confirm it, which records who and when.
   *
   * The database refuses `confirmed` without both, so this cannot half
   * happen. Nothing is sent by it yet - what it means today is that somebody
   * has read the order and says it is right.
   */
  async confirm(id: string, by: string): Promise<void> {
    const supabase = getAdminScopedClient();
    const { error } = await supabase
      .from('buying_orders')
      .update({ status: 'confirmed', confirmed_by: by, confirmed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'draft');
    if (error) throw new Error(`Could not confirm the order: ${error.message}`);
  },

  async remove(id: string): Promise<void> {
    const supabase = getAdminScopedClient();
    const { error } = await supabase.from('buying_orders').delete().eq('id', id);
    if (error) throw new Error(`Could not delete the order: ${error.message}`);
  },
};
