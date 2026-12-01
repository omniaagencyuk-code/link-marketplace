import { sourcingService } from '@/lib/services/sourcing-service';
import { pickCheapest, planCheapest, type CheapestPlan, type CheapestVerdict } from '@/lib/sourcing/cheapest';

/**
 * Reading the contested queue and working out what taking the cheapest
 * would do.
 *
 * The rule itself is `src/lib/sourcing/cheapest.ts` and reads nothing. This
 * is the half that reads: it asks `duplicateGroups` for the contested
 * domains - already converted, already ranked, already filtered to the ones
 * with something still waiting - and turns them into verdicts.
 *
 * Nothing here writes. `advanceApprovalRun` does the approving, through
 * `approveDraft`, which stays the only path anything extracted takes to a
 * listing.
 */

export interface CheapestSweep extends CheapestPlan {
  /** Contested domains looked at. */
  domains: number;
}

interface Decided {
  verdicts: CheapestVerdict[];
  /** Domains where approving would replace a seller we already buy from. */
  switched: Set<string>;
}

/**
 * A verdict per contested domain, and which of them change supplier.
 *
 * "Changes supplier" is asked here rather than in the rule, because it
 * needs to know whether the winner is a different seller from the approved
 * offer - which is a fact about the group, not about the price. It is
 * reported rather than acted on: the decision to allow those was taken
 * deliberately, and the count is how somebody sees how many there were.
 */
async function decide(): Promise<Decided> {
  const groups = await sourcingService.duplicateGroups();
  const verdicts: CheapestVerdict[] = [];
  const switched = new Set<string>();

  for (const group of groups) {
    const verdict = pickCheapest(group.domain, group.offers);
    verdicts.push(verdict);
    if (verdict.verdict !== 'approve') continue;

    const winner = group.offers.find((offer) => offer.draftId === verdict.draftId);
    const approved = group.offers.filter((offer) => offer.status === 'approved');
    const differentSeller = approved.some(
      (offer) =>
        offer.fromAddress.trim().toLowerCase() !== (winner?.fromAddress ?? '').trim().toLowerCase(),
    );
    if (differentSeller) switched.add(group.domain);
  }

  return { verdicts, switched };
}

/**
 * What a sweep would do, touching nothing.
 *
 * Read before written, the way `planRepeats` is, because the button that
 * runs this approves drafts and there is no undo: an approved draft became
 * a listing, and un-approving it would mean deciding which of the edits
 * since belong to the draft and which to a person.
 */
export async function planCheapestSweep(): Promise<CheapestSweep> {
  const { verdicts, switched } = await decide();
  return { domains: verdicts.length, ...planCheapest(verdicts, switched) };
}

/**
 * The next drafts to approve, cheapest-per-domain, at most `limit` of them.
 *
 * `exclude` carries the drafts a run has already failed on. Without it a
 * slice would be handed the same unparseable draft for ever: `listing_drafts`
 * has no failed status to move it to, so the run remembers instead - the
 * same arrangement `advanceApprovalRun` already has for the ordinary queue.
 *
 * Re-decided on every slice rather than planned once and stored. Approving a
 * domain's winner takes that domain out of contention, so the next read
 * naturally moves on, and a run that dies half way resumes from the truth
 * rather than from a plan that has since stopped being one.
 */
export async function nextCheapestBatch(
  limit: number,
  exclude: readonly string[] = [],
): Promise<{ draftId: string; domain: string }[]> {
  const skip = new Set(exclude.map(String));
  const { verdicts } = await decide();

  const batch: { draftId: string; domain: string }[] = [];
  for (const verdict of verdicts) {
    if (verdict.verdict !== 'approve') continue;
    if (skip.has(verdict.draftId)) continue;
    batch.push({ draftId: verdict.draftId, domain: verdict.domain });
    if (batch.length >= limit) break;
  }

  return batch;
}
