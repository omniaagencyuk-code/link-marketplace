'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, FileUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  addCsvLinesAction,
  previewCsvAction,
  type CsvPreview,
} from '@/app/admin/(protected)/buying/actions';
import { ORDER_COLUMNS, type OrderColumn } from '@/lib/buying/order-csv';
import { formatPrice } from '@/lib/utils/format';

/** The field names in the words the screen uses. */
const COLUMN_LABELS: Record<OrderColumn, string> = {
  domain: 'Domain',
  contactEmail: 'Contact email',
  cost: 'Cost',
  sell: 'Sell price',
  anchor: 'Anchor',
  targetUrl: 'Target URL',
  notes: 'Notes',
};

/**
 * Paste a file, see what it says, then add it.
 *
 * Two steps because the headings are matched rather than demanded, so they
 * can be matched wrongly - a column called "Client price" would land in the
 * cost column if nothing stopped it, and two hundred lines would be stored
 * at the wrong figure before anybody saw one. The mapping it chose is shown
 * beside the rows, and nothing is written until somebody presses the second
 * button.
 *
 * Refused rows are shown too, with the row number the spreadsheet shows and
 * the reason in the words somebody can act on. A file of two hundred lines
 * where eleven were quietly dropped is a file you ship believing you ordered
 * two hundred placements.
 */
export function PasteLines({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function look() {
    setMessage(null);
    startTransition(async () => setPreview(await previewCsvAction(text)));
  }

  function add() {
    if (!preview?.ok) return;
    startTransition(async () => {
      const outcome = await addCsvLinesAction(orderId, text, fileName);
      if (!outcome.ok) {
        setMessage(outcome.error);
        return;
      }
      setMessage(
        `Added ${outcome.added} ${outcome.added === 1 ? 'line' : 'lines'}` +
          (outcome.rejected ? `, and left ${outcome.rejected} that could not be read.` : '.'),
      );
      setText('');
      setPreview(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor="paste">Paste a CSV</Label>
        <textarea
          id="paste"
          rows={6}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            // The preview describes the old text the moment it changes.
            setPreview(null);
          }}
          placeholder={'Domain,Contact email,Cost,Sell price\nexample.com,editor@example.com,$150,$300'}
          className="mt-1.5 w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-[12px] leading-relaxed text-ink placeholder:text-muted focus:border-navy-900 focus:outline-none"
        />
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
          Headings are matched, so most spreadsheets work unchanged. A price needs its currency -
          write <strong>$150</strong> or <strong>150 USD</strong>, because a number on its own
          could be any of them.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48">
          <Label htmlFor="fileName">File name (optional)</Label>
          <Input
            id="fileName"
            value={fileName}
            onChange={(event) => setFileName(event.target.value)}
            placeholder="december.csv"
            className="mt-1.5"
          />
        </div>
        <Button variant="outline" disabled={busy || !text.trim()} onClick={look}>
          <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
          {busy ? 'Reading…' : 'Read it'}
        </Button>
        {preview?.ok ? (
          <Button variant="accent" disabled={busy || preview.lines.length === 0} onClick={add}>
            Add {preview.lines.length} {preview.lines.length === 1 ? 'line' : 'lines'}
          </Button>
        ) : null}
      </div>

      {preview?.error ? (
        <p role="alert" className="flex gap-2 text-[13px] text-negative">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {preview.error}
        </p>
      ) : null}

      {preview && preview.missing.length > 0 ? (
        <p role="alert" className="rounded-lg border border-negative/30 bg-negative/5 px-3 py-2 text-[13px] text-negative">
          This file has no{' '}
          {preview.missing.map((column) => COLUMN_LABELS[column].toLowerCase()).join(' and no ')}{' '}
          column. Nothing was read, because every row would have said the same thing.
        </p>
      ) : null}

      {preview && preview.mapping.length > 0 ? (
        <div className="rounded-lg border border-line bg-surface-sunken px-3 py-2.5">
          <p className="text-[12px] font-medium text-ink-soft">What each column was read as</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {preview.mapping.map((entry) => (
              <Badge key={entry.header} tone={entry.column ? 'neutral' : 'warning'}>
                {entry.header} → {entry.column ? COLUMN_LABELS[entry.column] : 'ignored'}
              </Badge>
            ))}
          </div>
          {Object.keys(ORDER_COLUMNS).length > 0 ? (
            <p className="mt-2 text-[12px] leading-relaxed text-muted">
              Check the cost column before adding. A heading like &ldquo;Client price&rdquo; can be
              read as what you pay rather than what you charge, and the figures look right either
              way.
            </p>
          ) : null}
        </div>
      ) : null}

      {preview?.ok && preview.repeated.length > 0 ? (
        <p className="text-[12px] text-ink-soft">
          {preview.repeated.length === 1 ? 'A domain appears' : 'Some domains appear'} more than
          once: {preview.repeated.join(', ')}. Left as they are - two placements on one site is a
          real thing, and only you can tell that from a duplicated paste.
        </p>
      ) : null}

      {preview?.ok && preview.rejected.length > 0 ? (
        <div className="rounded-lg border border-line">
          <p className="border-b border-line px-3 py-2 text-[12px] font-medium text-ink-soft">
            {preview.rejected.length} {preview.rejected.length === 1 ? 'row' : 'rows'} could not be
            read, and will not be added
          </p>
          <ul className="divide-y divide-line">
            {preview.rejected.slice(0, 25).map((row) => (
              <li key={`${row.row}-${row.domain}`} className="px-3 py-1.5 text-[12px]">
                <span className="tabular text-muted">Row {row.row}</span>{' '}
                <span className="font-medium text-ink">{row.domain || '(no domain)'}</span>{' '}
                <span className="text-ink-soft">— {row.because}</span>
              </li>
            ))}
          </ul>
          {preview.rejected.length > 25 ? (
            <p className="px-3 py-1.5 text-[12px] text-muted">
              and {preview.rejected.length - 25} more.
            </p>
          ) : null}
        </div>
      ) : null}

      {preview?.ok && preview.lines.length > 0 ? (
        <p className="text-[13px] text-ink-soft">
          {preview.lines.length} {preview.lines.length === 1 ? 'line is' : 'lines are'} ready, the
          first being <strong>{preview.lines[0]?.domain}</strong> at{' '}
          {formatPrice(preview.lines[0]?.costMinor ?? 0)} {preview.lines[0]?.costCurrency}.
        </p>
      ) : null}

      {message ? <p className="text-[13px] text-ink-soft">{message}</p> : null}
    </div>
  );
}
