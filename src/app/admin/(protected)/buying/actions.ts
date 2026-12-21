'use server';

import { revalidatePath } from 'next/cache';
import Papa from 'papaparse';
import { requireAdminSession } from '@/lib/auth/admin-access';
import { buyingOrderService } from '@/lib/services/buying-order-service';
import { readOrder, type OrderLine, type RejectedRow } from '@/lib/buying/order-lines';
import {
  mapHeaders,
  missingColumns,
  rowsToInputs,
  type HeaderMapping,
  type OrderColumn,
} from '@/lib/buying/order-csv';

/**
 * Building an order of placements we are buying.
 *
 * Every one of these is behind `requireAdminSession()`, and the tables they
 * write hold costs and publishers' addresses with no customer-facing policy
 * at all - see 0105.
 *
 * Reading a file is two steps on purpose. The headings are matched rather
 * than demanded, which means they can be matched wrongly: a column called
 * "Client price" lands in `cost` if nothing stops it, and two hundred lines
 * would be stored at the wrong figure before anybody saw one. So the parse
 * is shown first, with the mapping it chose, and nothing is written until
 * somebody has looked at it.
 */

export interface CsvPreview {
  ok: boolean;
  error?: string;
  mapping: HeaderMapping[];
  missing: OrderColumn[];
  lines: OrderLine[];
  rejected: RejectedRow[];
  repeated: string[];
}

const EMPTY: CsvPreview = { ok: false, mapping: [], missing: [], lines: [], rejected: [], repeated: [] };

/**
 * Read a pasted file without writing anything.
 *
 * Papa Parse rather than splitting on commas, for the reason the website
 * importer uses it: quoted values, embedded commas and newlines, mixed line
 * endings and a byte order mark are all ordinary in a file somebody exported
 * from a spreadsheet, and all of them break the obvious implementation.
 */
export async function previewCsvAction(text: string): Promise<CsvPreview> {
  await requireAdminSession();

  const raw = text.trim();
  if (!raw) return { ...EMPTY, error: 'Nothing pasted.' };

  const parsed = Papa.parse<Record<string, string>>(raw, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (header) => header.trim(),
  });

  const headers = (parsed.meta.fields ?? []).filter(Boolean);
  if (headers.length === 0) {
    return { ...EMPTY, error: 'No column headings on the first line.' };
  }

  const mapping = mapHeaders(headers);
  const missing = missingColumns(mapping);

  /*
    Stopped before the rows are read. A file with no cost column otherwise
    produces one refusal per row saying "no cost" - two hundred of them, each
    true and none of them the actual problem.
  */
  if (missing.length > 0) return { ...EMPTY, mapping, missing };

  const rows = parsed.data.filter((row) =>
    Object.values(row).some((value) => (value ?? '').toString().trim() !== ''),
  );
  const read = readOrder(rowsToInputs(mapping, rows));

  return { ok: true, mapping, missing, ...read };
}

export async function createOrderAction(name: string) {
  const session = await requireAdminSession();
  const clean = name.trim();
  if (!clean) return { ok: false as const, error: 'Give the order a name.' };

  try {
    const id = await buyingOrderService.create(clean, session.email);
    revalidatePath('/admin/buying');
    return { ok: true as const, id };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Could not start it.' };
  }
}

/**
 * Add the lines a file produced.
 *
 * The file is read again here rather than the preview being sent back and
 * stored. A round trip through the browser is a round trip somebody can
 * edit, and re-reading costs nothing - the parse is pure and the rules it
 * applies are the same ones, so the two cannot disagree about which rows
 * were usable.
 */
export async function addCsvLinesAction(orderId: string, text: string, fileName: string) {
  await requireAdminSession();

  const preview = await previewCsvAction(text);
  if (!preview.ok) {
    return { ok: false as const, error: preview.error ?? 'That file could not be read.' };
  }

  try {
    const added = await buyingOrderService.addLines(orderId, preview.lines, {
      source: 'csv',
      file: fileName.trim() || 'pasted',
    });
    revalidatePath(`/admin/buying/${orderId}`);
    return { ok: true as const, added, rejected: preview.rejected.length };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Could not add them.' };
  }
}

export async function addManualLineAction(orderId: string, input: Record<string, string>) {
  await requireAdminSession();

  // One row, through the same reader, so a typed line is held to exactly
  // what a pasted one is.
  const read = readOrder([input]);
  if (read.lines.length === 0) {
    return { ok: false as const, error: read.rejected[0]?.because ?? 'That line could not be read.' };
  }

  try {
    await buyingOrderService.addLines(orderId, read.lines, { source: 'manual' });
    revalidatePath(`/admin/buying/${orderId}`);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Could not add it.' };
  }
}

export async function removeLineAction(orderId: string, domain: string) {
  await requireAdminSession();
  await buyingOrderService.removeLine(orderId, domain);
  revalidatePath(`/admin/buying/${orderId}`);
  return { ok: true as const };
}

export async function confirmOrderAction(orderId: string) {
  const session = await requireAdminSession();
  try {
    await buyingOrderService.confirm(orderId, session.email);
    revalidatePath(`/admin/buying/${orderId}`);
    revalidatePath('/admin/buying');
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Could not confirm it.' };
  }
}

export async function deleteOrderAction(orderId: string) {
  await requireAdminSession();
  await buyingOrderService.remove(orderId);
  revalidatePath('/admin/buying');
  return { ok: true as const };
}
