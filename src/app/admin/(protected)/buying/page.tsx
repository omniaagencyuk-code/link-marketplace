import Link from 'next/link';
import { ShoppingCart } from 'lucide-react';
import { PageTitle } from '@/components/dashboard/page-title';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { buyingOrderService } from '@/lib/services/buying-order-service';
import { isSupabaseEnabled } from '@/lib/supabase/config';
import { formatDate } from '@/lib/utils/format';
import { NewOrder } from '@/components/admin/buying/new-order';

export const dynamic = 'force-dynamic';

/**
 * Orders we are placing with webmasters.
 *
 * The other side of the business from /admin/orders, which is a customer's
 * and is paid through Stripe. Nothing here sends anything yet: an order is
 * built, checked and confirmed, and confirming records who said it was right.
 */
export default async function BuyingOrdersPage() {
  if (!isSupabaseEnabled()) {
    return <PageTitle title="Buying orders" description="The database is not connected." />;
  }

  const orders = await buyingOrderService.list().catch(() => []);

  return (
    <div className="space-y-5">
      <PageTitle
        title="Buying orders"
        description="Placements we are buying. Paste a spreadsheet or add lines by hand, check the figures, then confirm. Nothing is emailed to a webmaster yet."
      />

      <NewOrder />

      {orders.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center">
            <ShoppingCart className="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
            <p className="mt-2 text-[13px] text-muted">
              No orders yet. Start one above and paste your list into it.
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <thead>
                <tr>
                  <Th>Order</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Lines</Th>
                  <Th>Started</Th>
                  <Th>By</Th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <Tr key={order.id}>
                    <Td>
                      <Link
                        href={`/admin/buying/${order.id}`}
                        className="font-medium text-accent-700 hover:underline"
                      >
                        {order.name}
                      </Link>
                    </Td>
                    <Td>
                      <Badge tone={order.status === 'confirmed' ? 'positive' : 'neutral'}>
                        {order.status}
                      </Badge>
                    </Td>
                    <Td className="tabular text-right">{order.lines}</Td>
                    <Td className="text-[13px] whitespace-nowrap text-ink-soft">
                      {formatDate(order.createdAt)}
                    </Td>
                    <Td className="text-[13px] text-ink-soft">{order.createdBy ?? '—'}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
