'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { confirmOrderAction } from '@/app/admin/(protected)/buying/actions';

/**
 * Confirm it, which records who and when.
 *
 * The database refuses `confirmed` without both, so this cannot half happen.
 * What it means today is that somebody has read the order and says it is
 * right - the confirm says so out loud, because when sending is built this
 * is the button that will release the emails and it should not quietly
 * change meaning underneath somebody.
 */
export function ConfirmOrder({ orderId, lines }: { orderId: string; lines: number }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function confirm() {
    if (
      !window.confirm(
        `Confirm this order of ${lines} ${lines === 1 ? 'placement' : 'placements'}? ` +
          'It records that you checked it. Nothing is emailed to a webmaster - sending is not built yet.',
      )
    ) {
      return;
    }

    setError(null);
    startTransition(async () => {
      const outcome = await confirmOrderAction(orderId);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex items-center gap-2">
      {error ? <span className="text-[12px] text-negative">{error}</span> : null}
      <Button variant="accent" size="sm" disabled={busy} onClick={confirm}>
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
        {busy ? 'Confirming…' : 'Confirm'}
      </Button>
    </div>
  );
}
