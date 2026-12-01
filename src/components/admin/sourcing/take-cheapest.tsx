'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Coins } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress-bar';
import {
  cheapestSweepPlanAction,
  startCheapestRunAction,
} from '@/app/admin/(protected)/sourcing/actions';
import type { ApprovalRun } from '@/lib/services/draft-approval-run';

/**
 * Approve the cheapest offer on every contested domain.
 *
 * The duplicates queue exists for a choice a person makes between two
 * sellers, and this makes that choice by rule instead. It is a policy
 * decision rather than a correctness one, taken deliberately: at 2,898
 * contested domains the alternative was not a careful human choice on each,
 * it was the queue never being worked at all.
 *
 * So the button says what it costs before it runs, in the confirm, with
 * numbers from a plan rather than adjectives - above all how many of the
 * approvals would **change who we buy from**, because that is the half with
 * a price attached and the half nobody can see from the cards.
 *
 * A background run, not a request. Each approval is around ten sequential
 * round trips; three thousand of them is twenty minutes, and
 * `/api/cron/draft-approvals` carries it a slice at a time so closing the
 * laptop does not stop it.
 */
export function TakeCheapest({ run }: { run: ApprovalRun | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const running = run?.status === 'running';
  const isCheapest = run?.mode === 'cheapest';

  /*
    While a run is going the page is the only thing that knows it moved, and
    only when it is asked again. In an effect with a cleanup, not during
    render: a `setTimeout` in the body starts a fresh timer on every render
    and clears none, so a long run would refresh itself faster and faster.
  */
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => router.refresh(), 4000);
    return () => clearTimeout(timer);
  }, [running, run?.approved, router]);

  function start() {
    setError(null);
    setNote(null);

    startTransition(async () => {
      const planned = await cheapestSweepPlanAction();
      if (!planned.ok) {
        setError(planned.error);
        return;
      }

      const { approve, switches, skipped, domains } = planned.plan;
      if (approve === 0) {
        setNote(
          `Nothing to approve across ${domains} ${domains === 1 ? 'domain' : 'domains'} - every one is either already on its cheapest price or has nothing comparable to pick from.`,
        );
        return;
      }

      /*
        The confirm is the whole safeguard, so it quotes the plan rather than
        describing it. The supplier switches are named separately because
        they are the irreversible part: approving replaces the cost we hold
        on a listing we are already selling, and there is no undo.
      */
      const switching = switches
        ? ` ${switches} of them ${switches === 1 ? 'changes' : 'change'} who we buy from, replacing the price we already hold on a listing.`
        : '';
      const left = [
        skipped['already-cheapest'] && `${skipped['already-cheapest']} already on the cheapest price`,
        skipped['nothing-comparable'] && `${skipped['nothing-comparable']} with no comparable price`,
        skipped['suspiciously-low'] && `${skipped['suspiciously-low']} where the cheapest looks misread`,
      ].filter(Boolean);
      const leaving = left.length ? ` Left alone: ${left.join(', ')}.` : '';

      if (
        !window.confirm(
          `Approve the cheapest offer on ${approve} of ${domains} ${domains === 1 ? 'domain' : 'domains'}.${switching}${leaving} This cannot be undone - an approved draft becomes the price we are recorded as paying. Continue?`,
        )
      ) {
        return;
      }

      const outcome = await startCheapestRunAction();
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="rounded-lg border border-line bg-surface-sunken px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-ink-soft">
          Or take the cheapest everywhere. Skips anything with no price, anything whose currency
          could not be converted, and any domain already on its cheapest offer.{' '}
          <strong>The cheapest is often a reseller rather than the site&rsquo;s owner.</strong>
        </p>
        <Button variant="outline" size="sm" disabled={pending || running} onClick={start}>
          <Coins className="h-3.5 w-3.5" aria-hidden="true" />
          {pending ? 'Working…' : running ? 'A run is going' : 'Take the cheapest everywhere'}
        </Button>
      </div>

      {running && isCheapest ? (
        <div className="mt-2.5">
          <ProgressBar
            done={run.approved + run.failed}
            total={Math.max(1, run.total)}
            label="Taking the cheapest"
          />
          <p className="mt-1 text-[12px] text-muted">
            {run.approved.toLocaleString()} approved
            {run.failed ? `, ${run.failed.toLocaleString()} failed` : ''} of about{' '}
            {run.total.toLocaleString()}. It carries on if you close this page.
          </p>
        </div>
      ) : null}

      {running && !isCheapest ? (
        <p className="mt-2 text-[12px] text-muted">
          An approve-all run is already going on the publisher inbox. Only one runs at a time, so
          this waits until that one finishes.
        </p>
      ) : null}

      {note ? <p className="mt-2 text-[12px] text-muted">{note}</p> : null}

      {error ? (
        <p role="alert" className="mt-2 flex gap-2 text-[12px] text-negative">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          {error}
        </p>
      ) : null}
    </div>
  );
}
