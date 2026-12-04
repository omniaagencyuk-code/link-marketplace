import { matchedBelowHeadline } from '@/lib/services/query-engine';
import { linkTypeLabels } from '@/lib/utils/labels';
import { formatPrice } from '@/lib/utils/format';
import type { WebsiteListItem, WebsiteQuery } from '@/lib/types';

/**
 * Why a listing priced above the cap is in the results.
 *
 * The filter and the price beside this answer different questions. The
 * filter lets a listing through when *any* available placement is inside
 * the budget; the price shows the headline placement, which is guest post
 * first whatever was asked for. So a site with a 229 guest post and a 150
 * niche edit comes back under a 200 cap - correctly - and then prints 229,
 * which reads as a filter that does not work.
 *
 * The row is right to be there and the headline is right to be the
 * headline: changing which placement leads would change what `Add` adds and
 * what `price-asc` sorts by, and dropping the listing would hide a site
 * somebody can afford from. What was missing was the sentence.
 *
 * One component for the table and the cards, because two of them would
 * eventually explain the same thing in two ways, and the one that drifted
 * would be the one nobody was reading.
 *
 * Silent unless there is something to say - `matchedBelowHeadline` returns
 * nothing when no price filter is set or the headline is already inside it.
 */
export function MatchedNote({
  website,
  query,
  className = '',
}: {
  website: WebsiteListItem;
  /**
   * Absent where there is no filter to explain - a saved list, a shortlist,
   * anywhere a listing is shown because somebody chose it rather than
   * because it matched something.
   */
  query?: WebsiteQuery;
  className?: string;
}) {
  const matched = query ? matchedBelowHeadline(website, query) : null;
  if (!matched) return null;

  return (
    <span className={`text-[11px] font-normal whitespace-nowrap text-muted ${className}`}>
      {linkTypeLabels[matched.type]} {formatPrice(matched.priceMinor)}
    </span>
  );
}
