'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { createOrderAction } from '@/app/admin/(protected)/buying/actions';

/** Start one, and go straight to it - the next thing is always to fill it. */
export function NewOrder() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function start() {
    setError(null);
    startTransition(async () => {
      const outcome = await createOrderAction(name);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      setName('');
      router.push(`/admin/buying/${outcome.id}`);
    });
  }

  return (
    <Card>
      <CardContent className="flex flex-wrap items-end gap-2 py-4">
        <div className="min-w-64 flex-1">
          <Label htmlFor="orderName">New order</Label>
          <Input
            id="orderName"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && name.trim()) start();
            }}
            placeholder="December links for Acme"
            className="mt-1.5"
          />
        </div>
        <Button variant="accent" disabled={busy || !name.trim()} onClick={start}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {busy ? 'Starting…' : 'Start it'}
        </Button>
        {error ? <p className="text-[13px] text-negative">{error}</p> : null}
      </CardContent>
    </Card>
  );
}
