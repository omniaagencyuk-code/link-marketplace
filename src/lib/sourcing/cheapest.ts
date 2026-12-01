import { UNDERCUT_FLOOR, type RankedOffer } from '@/lib/sourcing/offers';

/**
 * Picking the cheapest offer on a contested domain, without reading it.
 *
 * The duplicates queue exists for a decision a person makes: a publisher
 * answers, so does a reseller who has that publisher in their portfolio, two
 * prices arrive, and somebody chooses. `repeat-offers.ts` settles the part of
 * that queue which is not a decision - one seller quoting the same site twice
 * - and deliberately leaves two different sellers alone, because choosing
 * between them is the whole point of the page.
 *
 * This chooses between them anyway, on one rule: take the cheapest. It is a
 * policy decision rather than a correctness one, made deliberately by the
 * person whose money it is, because at 2,898 contested domains the realistic
 * alternative was not a careful human choice on each - it was the queue never
 * being worked at all.
 *
 * What that costs, stated plainly because the page says it too: the cheapest
 * offer is often a reseller rather than the site's owner, so running this
 * re-points supply at whoever quoted lowest. `offersNote` is the sentence
 * that warns about it and it is still true. The decision was to accept that.
 *
 * ## What it still refuses
 *
 * These are not second-guessing the policy. Each one is a case where
 * "cheapest" is not a price we could honour, and approving it would write a
 * cost we never agreed:
 *
 * - **No price is not a cheap price.** An offer that quoted nothing cannot
 *   win, and a domain where nothing pending carries a convertible figure is
 *   left alone entirely.
 * - **An unconvertible figure is not cheaper than anything.** `rankOffers`
 *   already sorts those last rather than first, for the reason the margin
 *   report does: a number without its currency looked cheapest once and was
 *   not.
 * - **What we already pay can be the cheapest.** If the offer we approved
 *   earlier is at or below everything still waiting, approving anything here
 *   would raise the cost. "Approve the cheapest" means nothing to do.
 * - **A tenth is a misreading, not a bargain.** The same floor
 *   `repeat-offers.ts` applies to an undercut, for the same reason: a
 *   ten-post package read as one placement, or a DKK figure tagged EUR,
 *   arrives looking like the best price on the page. Five sellers at 90 and
 *   one at 4 is a parsing error, and the number it writes becomes what we
 *   think the placement costs.
 *
 * Reads nothing and decides everything, so the rule can be asserted against
 * without a database - the arrangement `offers.ts` and `queue.ts` already
 * have.
 */

export type CheapestVerdict =
  /** Approve this draft. It is the cheapest thing on the domain we can compare. */
  | { domain: string; verdict: 'approve'; draftId: string; because: string }
  /** Leave the domain alone, and why. */
  | { domain: string; verdict: 'skip'; reason: SkipReason; because: string };

export type SkipReason =
  /** Nothing still waiting carries a figure we could convert. */
  | 'nothing-comparable'
  /** The offer already approved is at or below everything waiting. */
  | 'already-cheapest'
  /** The winner is under a tenth of the next price, so it reads as a misreading. */
  | 'suspiciously-low';

const comparable = (offer: RankedOffer): boolean => offer.costInBase != null;

/**
 * The offers that count as prices on this domain.
 *
 * Pending and approved: one is a figure somebody is offering, the other is
 * the figure we are paying. A rejected draft is neither - somebody read it
 * and said no - so it cannot win, and it is not the yardstick the floor
 * below measures against either. A rejected quote of 1,000 would otherwise
 * make an ordinary 90 look like a misreading and hold it back.
 */
const live = (offer: RankedOffer): boolean =>
  offer.status === 'pending' || offer.status === 'approved';

/**
 * The verdict for one contested domain.
 *
 * `ranked` is what `rankOffers` produced: converted, cheapest first,
 * unconvertible last. It carries the approved offers as well as the waiting
 * ones, which matters - what we already pay is one of the prices being
 * compared, not context beside them.
 */
export function pickCheapest(domain: string, ranked: readonly RankedOffer[]): CheapestVerdict {
  const waiting = ranked.filter((offer) => offer.status === 'pending' && comparable(offer));

  const skip = (reason: SkipReason, because: string): CheapestVerdict => ({
    domain,
    verdict: 'skip',
    reason,
    because,
  });

  /*
    The cheapest of what is waiting, not `offer.cheapest`. That flag marks the
    cheapest offer of any status, so it can sit on the approved row, or on a
    draft somebody already rejected. Following it would mean approving a
    quote a person has read and said no to, which is the one thing worse
    than approving an unread one.
  */
  const winner = waiting.reduce<RankedOffer | null>(
    (best, offer) => (best == null || (offer.costInBase as number) < (best.costInBase as number) ? offer : best),
    null,
  );

  if (!winner) {
    return skip(
      'nothing-comparable',
      'Nothing still waiting quoted a price we could convert, so there is nothing to compare.',
    );
  }

  const theirs = winner.costInBase as number;

  // What we already pay is one of the prices on the table.
  const approved = ranked.filter((offer) => offer.status === 'approved' && comparable(offer));
  const held = approved.reduce<number | null>(
    (low, offer) => (low == null || (offer.costInBase as number) < low ? (offer.costInBase as number) : low),
    null,
  );

  if (held != null && held <= theirs) {
    return skip(
      'already-cheapest',
      'The offer already approved is at or below everything still waiting, so approving one would cost more.',
    );
  }

  /*
    The floor is measured against the next price on the domain, whatever its
    status - the thing that makes a figure look wrong is the others around
    it. With nothing to compare against there is no floor, because one offer
    on its own is not a claim about being cheaper than anything.
  */
  const others = ranked
    .filter((offer) => offer.draftId !== winner.draftId && comparable(offer) && live(offer))
    .map((offer) => offer.costInBase as number);
  const next = others.length > 0 ? Math.min(...others) : null;

  if (next != null && theirs < next * UNDERCUT_FLOOR) {
    return skip(
      'suspiciously-low',
      'The cheapest is under a tenth of the next price on this domain, which reads as a misreading rather than a discount.',
    );
  }

  return {
    domain,
    verdict: 'approve',
    draftId: winner.draftId,
    because: held != null ? 'Cheaper than the offer we approved before.' : 'The cheapest offer waiting.',
  };
}

export interface CheapestPlan {
  /** Domains where one draft would be approved. */
  approve: number;
  /** Domains that would change which seller we buy from. */
  switches: number;
  /** Domains left alone, by reason. */
  skipped: Record<SkipReason, number>;
}

/** What a sweep over these domains would do, counted without doing it. */
export function planCheapest(verdicts: readonly CheapestVerdict[], switched: ReadonlySet<string>): CheapestPlan {
  const plan: CheapestPlan = {
    approve: 0,
    switches: 0,
    skipped: { 'nothing-comparable': 0, 'already-cheapest': 0, 'suspiciously-low': 0 },
  };

  for (const verdict of verdicts) {
    if (verdict.verdict === 'approve') {
      plan.approve += 1;
      if (switched.has(verdict.domain)) plan.switches += 1;
    } else {
      plan.skipped[verdict.reason] += 1;
    }
  }

  return plan;
}
