import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { PageTitle } from '@/components/dashboard/page-title';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { buyingOrderService } from '@/lib/services/buying-order-service';
import { isSupabaseEnabled } from '@/lib/supabase/config';
import { formatPrice } from '@/lib/utils/format';
import { PasteLines } from '@/components/admin/buying/paste-lines';
import { ConfirmOrder } from '@/components/admin/buying/confirm-order';

export const dynamic = 'force-dynamic';

/** Minor units in one currency, written so the currency is never implied. */
function money(minor: number, currency: string) {
  return `${formatPrice(minor)} ${currency}`;
}

export default async function BuyingOrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!isSupabaseEnabled()) {
    return <PageTitle title="Buying order" description="The database is not connected." />;
  }

  const { id } = await params;
  const order = await buyingOrderService.get(id).catch(() => null);
  if (!order) notFound();

  const { totals } = order;

  return (
    <div className="space-y-5">
      <PageTitle
        title={order.name}
        description={
          order.status === 'confirmed'
            ? `Confirmed by ${order.confirmedBy ?? 'somebody'}. Nothing has been emailed - sending is not built yet.`
            : 'Paste a spreadsheet or add lines by hand, check the figures, then confirm.'
        }
        action={
          <Button asChild variant="outline">
            <Link href="/admin/buying">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              All orders
            </Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>
            What it comes to
            <span className="ml-2 text-[13px] font-normal text-muted">
              {totals.lines} {totals.lines === 1 ? 'line' : 'lines'}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <p className="text-[12px] text-muted">We pay</p>
              {/*
                Per currency and never added across them. 0019 does not
                convert a stored cost and 0098 refuses a median across
                currencies for the same reason: added together they are a
                figure nobody quoted.
              */}
              {Object.keys(totals.costByCurrency).length === 0 ? (
                <p className="tabular text-[17px] font-semibold text-ink">—</p>
              ) : (
                Object.entries(totals.costByCurrency).map(([currency, minor]) => (
                  <p key={currency} className="tabular text-[17px] font-semibold text-ink">
                    {money(minor, currency)}
                  </p>
                ))
              )}
            </div>
            <div>
              <p className="text-[12px] text-muted">Client pays</p>
              {Object.keys(totals.sellByCurrency).length === 0 ? (
                <p className="tabular text-[17px] font-semibold text-ink">—</p>
              ) : (
                Object.entries(totals.sellByCurrency).map(([currency, minor]) => (
                  <p key={currency} className="tabular text-[17px] font-semibold text-ink">
                    {money(minor, currency)}
                  </p>
                ))
              )}
            </div>
            <div>
              <p className="text-[12px] text-muted">Margin</p>
              <p className="tabular text-[17px] font-semibold text-ink">
                {totals.marginInBase == null
                  ? '—'
                  : `${formatPrice(totals.marginInBase)}${
                      totals.marginPct == null ? '' : ` (${totals.marginPct.toFixed(1)}%)`
                    }`}
              </p>
            </div>
          </div>

          {/*
            Why a margin is missing, rather than a dash and nothing. Withheld
            when any line lacks a sell price - the whole cost against part of
            the revenue would read as a loss - and when a currency had no
            rate, which is nobody's fault and everybody's first question.
          */}
          {totals.marginInBase == null && totals.lines > 0 ? (
            <p className="text-[12px] leading-relaxed text-muted">
              No margin yet
              {totals.priced < totals.lines
                ? `: ${totals.lines - totals.priced} of ${totals.lines} ${
                    totals.lines - totals.priced === 1 ? 'line has' : 'lines have'
                  } no sell price, and the whole cost against part of the revenue would read as a loss`
                : ''}
              {totals.unconverted.length > 0
                ? `${totals.priced < totals.lines ? '. Also' : ':'} no exchange rate for ${totals.unconverted.join(', ')}`
                : ''}
              .
            </p>
          ) : null}
        </CardContent>
      </Card>

      {order.status === 'draft' ? (
        <Card>
          <CardHeader>
            <CardTitle>Add lines</CardTitle>
          </CardHeader>
          <CardContent>
            <PasteLines orderId={order.id} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Lines</CardTitle>
          {order.status === 'draft' && order.orderLines.length > 0 ? (
            <ConfirmOrder orderId={order.id} lines={order.orderLines.length} />
          ) : (
            <Badge tone={order.status === 'confirmed' ? 'positive' : 'neutral'}>{order.status}</Badge>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {order.orderLines.length === 0 ? (
            <p className="px-4 py-8 text-center text-[13px] text-muted">
              Nothing on it yet.
            </p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Domain</Th>
                  <Th>Contact</Th>
                  <Th className="text-right">We pay</Th>
                  <Th className="text-right">Client pays</Th>
                  <Th>Anchor</Th>
                  <Th>From</Th>
                </tr>
              </thead>
              <tbody>
                {order.orderLines.map((line) => (
                  <Tr key={`${line.domain}-${line.row}`}>
                    <Td className="font-medium text-ink">{line.domain}</Td>
                    <Td className="text-[13px] text-ink-soft">{line.contactEmail}</Td>
                    <Td className="tabular text-right whitespace-nowrap">
                      {money(line.costMinor, line.costCurrency)}
                    </Td>
                    <Td className="tabular text-right whitespace-nowrap text-ink-soft">
                      {line.sellMinor != null && line.sellCurrency
                        ? money(line.sellMinor, line.sellCurrency)
                        : '—'}
                    </Td>
                    <Td className="text-[13px] text-ink-soft">{line.anchor ?? '—'}</Td>
                    {/*
                      Where the address came from. A file may bring in
                      addresses for sites we do not carry, so this is what
                      stands in for `website_contacts` vouching for them.
                    */}
                    <Td className="text-[12px] whitespace-nowrap text-muted">
                      {line.row > 0 ? `row ${line.row}` : 'typed'}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
