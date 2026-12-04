import type {
  LinkTypeSlug,
  PaginatedResult,
  SortKey,
  Website,
  WebsiteListItem,
  WebsiteQuery,
} from '@/lib/types';

/**
 * Order services are presented in across list views.
 *
 * Exported because a package has to break the same tie: where two available
 * services cost the same, the one a package puts in the basket must be the
 * one a list view would have shown, and a second ordering kept elsewhere
 * would eventually disagree with this one.
 */
export const servicePriority: LinkTypeSlug[] = ['guest-post', 'niche-edit', 'digital-pr'];

/**
 * The services a listing is priced from, in the order it presents them.
 *
 * Available ones where there are any, every one where there are not - so a
 * listing whose services are all paused still has a price rather than
 * reading as free. Exported because the sales drafter needs the same
 * headline price from a much narrower read than a whole `Website`, and two
 * expressions of "what does this site cost" is one too many when one of them
 * ends up in an email.
 */
export function pricedServices<S extends { type: LinkTypeSlug; available: boolean }>(
  services: S[],
): S[] {
  const available = services.filter((service) => service.available);
  const pool = available.length > 0 ? available : services;

  return [...pool].sort(
    (a, b) => servicePriority.indexOf(a.type) - servicePriority.indexOf(b.type),
  );
}

/** Attach the denormalised fields list views and sorting rely on. */
export function toListItem(website: Website): WebsiteListItem {
  const ordered = pricedServices(website.services);
  const headlineService = ordered[0] ?? null;

  return {
    ...website,
    headlineService,
    headlinePriceMinor: headlineService?.priceMinor ?? 0,
    lowestPriceMinor: ordered.length
      ? Math.min(...ordered.map((service) => service.priceMinor))
      : 0,
    fastestTurnaroundDays: headlineService?.turnaroundMinDays ?? 0,
    availableLinkTypes: ordered.map((service) => service.type),
  };
}

/**
 * The placement that got a listing past a price filter, when it is not the
 * one the row is showing.
 *
 * The filter and the price column answer two different questions, and until
 * now nothing on screen said so. The filter asks whether a listing sells
 * *anything* inside the budget; the price column shows the headline
 * placement, which is guest post first whatever the filter says. So a site
 * whose guest post is 229 and whose niche edit is 150 came back under a 200
 * cap - correctly, it has something in budget - and then printed 229 beside
 * it, which reads as a broken filter.
 *
 * Deliberately not fixed by changing which placement leads, or by dropping
 * the listing. Leading with the cheaper one would change what `Add` adds and
 * what `price-asc` sorts by; dropping it would hide a site somebody can
 * afford to buy from because the product they did not ask about is dearer.
 * The row is right to be there and the headline is right to be the headline
 * - what was missing is the sentence explaining the gap.
 *
 * Null when there is nothing to explain: no price filter, or a headline
 * already inside it. The caller renders nothing in that case rather than a
 * second price nobody asked about.
 */
export function matchedBelowHeadline(
  item: WebsiteListItem,
  query: WebsiteQuery,
): { type: LinkTypeSlug; priceMinor: number } | null {
  if (!query.price) return null;
  if (withinRange(item.headlinePriceMinor, query.price)) return null;

  /*
    The same predicate `matchesQuery` filters on, so the explanation cannot
    name a placement the filter would not have accepted - available, of a
    type the customer asked for, and inside the window.
  */
  const eligible = item.services.filter(
    (service) =>
      service.available &&
      (!query.linkTypes?.length || query.linkTypes.includes(service.type)) &&
      withinRange(service.priceMinor, query.price),
  );

  if (eligible.length === 0) return null;

  const cheapest = eligible.reduce((low, service) =>
    service.priceMinor < low.priceMinor ? service : low,
  );

  return { type: cheapest.type, priceMinor: cheapest.priceMinor };
}

/** The keyword count, or the value that sorts an unmeasured listing last. */
function keywordsFor(item: WebsiteListItem, whenUnknown: number): number {
  return typeof item.metrics.organicKeywords === 'number'
    ? item.metrics.organicKeywords
    : whenUnknown;
}

function withinRange(value: number, range?: { min?: number; max?: number }) {
  if (!range) return true;
  if (range.min !== undefined && value < range.min) return false;
  if (range.max !== undefined && value > range.max) return false;
  return true;
}

/** Simple relevance score: domain match beats title, which beats description. */
function relevanceScore(item: WebsiteListItem, term: string) {
  if (!term) return 0;
  const needle = term.toLowerCase();
  let score = 0;
  if (item.domain.toLowerCase().startsWith(needle)) score += 100;
  if (item.domain.toLowerCase().includes(needle)) score += 60;
  if (item.title.toLowerCase().includes(needle)) score += 30;
  if (item.niche?.includes(needle)) score += 20;
  if (item.description.toLowerCase().includes(needle)) score += 10;
  return score;
}

export function matchesQuery(item: WebsiteListItem, query: WebsiteQuery) {
  const term = query.search?.trim().toLowerCase() ?? '';
  if (term) {
    /*
      `?? ''`, not the interpolation's own `null`.

      A template literal renders a null niche as the four characters "null",
      so a customer searching for "null" would have matched every
      uncategorised listing and nothing else - the JavaScript version of the
      trap the SQL has with `||`, where a null nulls the whole string and the
      listing vanishes from search entirely. Both sides coalesce to empty,
      which is what "no niche to match on" should mean.
    */
    const haystack = `${item.domain} ${item.title} ${item.description} ${item.niche ?? ''} ${item.secondaryNiches.join(' ')}`.toLowerCase();
    if (!term.split(/\s+/).every((part) => haystack.includes(part))) return false;
  }

  // Uncategorised is excluded by a niche filter, not included in every one -
  // the rule the country filter below already follows.
  if (query.niches?.length) {
    const inPrimary = item.niche !== null && query.niches.includes(item.niche);
    const inSecondary = item.secondaryNiches.some((niche) => query.niches!.includes(niche));
    if (!inPrimary && !inSecondary) return false;
  }

  // A listing with no stated market is excluded by a country filter, not
  // included in every one. "Publishers in the United States" has to mean
  // publishers somebody has placed in the United States.
  if (query.countries?.length) {
    if (!item.country || !query.countries.includes(item.country)) return false;
  }
  /*
    Where the readers are, rather than where the publisher is.

    `some` over the split, so an unmeasured listing is excluded rather than
    waved through: an empty array satisfies nothing, which is the answer we
    want. The share compared is the stored one - recomputing it from the
    visit count would be a second definition of the same number, free to
    disagree with the one drawn in the row.
  */
  if (query.audienceCountry) {
    const wanted = query.audienceCountry.toUpperCase();
    const matchesAudience = item.metrics.audienceSplit.some((slice) => {
      if ((slice.country ?? '').toUpperCase() !== wanted) return false;
      if (query.audienceShareMin !== undefined && slice.share < query.audienceShareMin) return false;
      if (query.audienceTrafficMin !== undefined && (slice.traffic ?? 0) < query.audienceTrafficMin) {
        return false;
      }
      return true;
    });
    if (!matchesAudience) return false;
  }

  if (query.languages?.length && !query.languages.includes(item.language)) return false;

  if (query.linkTypes?.length) {
    const hasType = item.services.some(
      (service) => service.available && query.linkTypes!.includes(service.type),
    );
    if (!hasType) return false;
  }

  if (query.linkAttribute && item.rules.linkAttribute !== query.linkAttribute) return false;
  if (!withinRange(item.metrics.domainRating, query.domainRating)) return false;
  if (!withinRange(item.metrics.organicTraffic, query.organicTraffic)) return false;
  if (!withinRange(item.metrics.referringDomains, query.referringDomains)) return false;

  if (query.price) {
    // A site matches if any offered service falls inside the price window.
    const prices = item.services
      .filter(
        (service) =>
          service.available &&
          (!query.linkTypes?.length || query.linkTypes.includes(service.type)),
      )
      .map((service) => service.priceMinor);
    if (!prices.some((price) => withinRange(price, query.price))) return false;
  }

  if (query.maxTurnaroundDays !== undefined) {
    const fastest = Math.min(
      ...item.services
        .filter((service) => service.available)
        .map((service) => service.turnaroundMaxDays),
    );
    if (!Number.isFinite(fastest) || fastest > query.maxTurnaroundDays) return false;
  }

  if (query.verifiedOnly && !item.verified) return false;

  return true;
}

export function sortItems(items: WebsiteListItem[], sort: SortKey, term: string) {
  const sorted = [...items];
  switch (sort) {
    case 'price-asc':
      sorted.sort((a, b) => a.headlinePriceMinor - b.headlinePriceMinor);
      break;
    case 'price-desc':
      sorted.sort((a, b) => b.headlinePriceMinor - a.headlinePriceMinor);
      break;
    case 'dr-asc':
      sorted.sort((a, b) => a.metrics.domainRating - b.metrics.domainRating);
      break;
    case 'dr-desc':
      sorted.sort((a, b) => b.metrics.domainRating - a.metrics.domainRating);
      break;
    case 'traffic-asc':
      sorted.sort((a, b) => a.metrics.organicTraffic - b.metrics.organicTraffic);
      break;
    case 'traffic-desc':
      sorted.sort((a, b) => b.metrics.organicTraffic - a.metrics.organicTraffic);
      break;
    case 'rd-asc':
      sorted.sort((a, b) => a.metrics.referringDomains - b.metrics.referringDomains);
      break;
    case 'rd-desc':
      sorted.sort((a, b) => b.metrics.referringDomains - a.metrics.referringDomains);
      break;
    /*
      Unmeasured sorts last either way.

      `organicKeywords` is undefined on a listing the refresh has not reached,
      and treating that as zero would put every unmeasured site at the top of
      "fewest keywords" - a ranking of our own coverage rather than of the
      inventory.
    */
    case 'kw-asc':
      sorted.sort((a, b) => keywordsFor(a, Infinity) - keywordsFor(b, Infinity));
      break;
    case 'kw-desc':
      sorted.sort((a, b) => keywordsFor(b, -1) - keywordsFor(a, -1));
      break;
    case 'turnaround-asc':
      sorted.sort((a, b) => a.fastestTurnaroundDays - b.fastestTurnaroundDays);
      break;
    case 'turnaround-desc':
      sorted.sort((a, b) => b.fastestTurnaroundDays - a.fastestTurnaroundDays);
      break;
    case 'newest':
      sorted.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      break;
    case 'relevance':
    default:
      sorted.sort((a, b) => {
        const scoreDelta = relevanceScore(b, term) - relevanceScore(a, term);
        if (scoreDelta !== 0) return scoreDelta;
        // Fall back to a quality signal so the default order is still useful.
        const aQuality = a.metrics.domainRating * 1000 + a.completedOrders;
        const bQuality = b.metrics.domainRating * 1000 + b.completedOrders;
        return bQuality - aQuality;
      });
  }
  return sorted;
}

export function paginate<T>(items: T[], page: number, pageSize: number): PaginatedResult<T> {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    total: items.length,
    page: safePage,
    pageSize,
    totalPages,
  };
}

/** Run a full query against an in-memory collection. */
export function runQuery(
  source: WebsiteListItem[],
  query: WebsiteQuery,
): PaginatedResult<WebsiteListItem> {
  const filtered = source.filter((item) => matchesQuery(item, query));
  const sorted = sortItems(filtered, query.sort ?? 'relevance', query.search?.trim() ?? '');
  return paginate(sorted, query.page ?? 1, query.pageSize ?? 25);
}
