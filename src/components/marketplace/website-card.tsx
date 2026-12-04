import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DomainRating } from '@/components/shared/metric';
import { LinkTypeList } from '@/components/shared/link-type-badge';
import { VerifiedBadge } from '@/components/shared/verified-badge';
import { DurabilityBadge } from '@/components/shared/durability-badge';
import { FavouriteButton } from './favourite-button';
import { AddToOrderButton } from './add-to-order-button';
import { WebsiteSnippet } from './website-snippet';
import { AudienceBars } from './audience-bars';
import { nicheName } from '@/lib/data/categories';
import { FlowMetrics, TopicChips } from './majestic-badges';
import { countryName } from '@/lib/data/countries';
import { Flag } from '@/components/shared/flag';
import { formatCompactNumber, formatPrice, formatTurnaround } from '@/lib/utils/format';
import { MatchedNote } from './matched-note';
import { linkTypeLabels } from '@/lib/utils/labels';
import { cn } from '@/lib/utils/cn';
import type { WebsiteListItem , WebsiteQuery } from '@/lib/types';

/**
 * Compact stacked card used on mobile and in the grid view.
 *
 * The snippet is optional: the card is also the saved-websites card, where
 * there is no single-open state to belong to and the name should still
 * navigate. Passing `onToggleExpand` is what turns the name into a toggle.
 */
export function WebsiteCard({
  website,
  query,
  expanded = false,
  onToggleExpand,
}: {
  website: WebsiteListItem;
  /**
   * What was asked for, so the price can explain itself. See `MatchedNote`.
   * Omitted where the card is not showing a filtered result.
   */
  query?: WebsiteQuery;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const lead = website.headlineService;
  const snippetId = `snippet-card-${website.id}`;

  return (
    <article className="rounded-[var(--radius-card)] border border-line bg-white p-4 shadow-[var(--shadow-card)] transition-shadow hover:shadow-[var(--shadow-raised)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {onToggleExpand ? (
              <button
                type="button"
                onClick={onToggleExpand}
                aria-expanded={expanded}
                aria-controls={snippetId}
                className="flex min-w-0 items-center gap-1 text-left text-[15px] font-semibold text-ink hover:text-accent-700"
              >
                <ChevronDown
                  className={cn(
                    'h-4 w-4 shrink-0 text-muted transition-transform',
                    expanded && 'rotate-180',
                  )}
                  aria-hidden="true"
                />
                <span className="truncate">{website.domain}</span>
              </button>
            ) : (
              <Link
                href={`/websites/${website.slug}`}
                className="truncate text-[15px] font-semibold text-ink hover:text-accent-700"
              >
                {website.domain}
              </Link>
            )}
            {website.verified ? <VerifiedBadge /> : null}
            <DurabilityBadge durability={website.durability} />
          </div>
          {/* Clamped until the card is expanded, where the whole point is to
              see more than the list showed. */}
          <p className={cn('mt-1 text-[12px] text-muted', !expanded && 'line-clamp-2')}>
            {website.description}
          </p>
        </div>
        <FavouriteButton websiteId={website.id} domain={website.domain} />
      </div>

      {/*
        Keywords belongs here because the card is the collapsed row on a
        phone - the table is desktop only - and the panel below omits the SEO
        card precisely to avoid repeating this row. Without it the metric is
        invisible to anybody on mobile.

        Three across then two, rather than five: at 390px five columns put
        "Ref. domains" over three lines and pushed "Turnaround" off the card.
      */}
      <dl className="mt-3.5 grid grid-cols-3 gap-x-2 gap-y-3 border-y border-line py-3 sm:grid-cols-5">
        <Metric label="DR">
          <DomainRating value={website.metrics.domainRating} />
        </Metric>
        <Metric label="Traffic">
          <span className="tabular text-[13px] font-semibold text-ink">
            {formatCompactNumber(website.metrics.organicTraffic)}
          </span>
        </Metric>
        <Metric label="Keywords">
          {typeof website.metrics.organicKeywords === 'number' ? (
            <span className="tabular text-[13px] font-semibold text-ink">
              {formatCompactNumber(website.metrics.organicKeywords)}
            </span>
          ) : (
            <span className="text-[13px] text-muted" title="Not measured yet">
              —
            </span>
          )}
        </Metric>
        <Metric label="Ref. domains">
          <span className="tabular text-[13px] font-semibold text-ink">
            {formatCompactNumber(website.metrics.referringDomains)}
          </span>
        </Metric>
        <Metric label="Turnaround">
          <span className="tabular text-[13px] font-semibold whitespace-nowrap text-ink">
            {lead ? formatTurnaround(lead.turnaroundMinDays, lead.turnaroundMaxDays) : '—'}
          </span>
        </Metric>

        {/*
          Where the readers are, which the table shows as its own column and
          this card did not show at all.

          That gap mattered more than it looks: the table is desktop-only, so
          on a phone the metric the redesign put in front of everything else
          was the one metric missing - and the filter that narrows by it can
          be set from a phone. Spanning the full width rather than taking a
          sixth cell, because two flags, two bars and two figures do not fit
          in a fifth of a card.
        */}
        <div className="col-span-3 mt-1 border-t border-line pt-3 sm:col-span-5">
          <dt className="text-[10px] font-medium tracking-wide text-muted uppercase">
            Readers in
          </dt>
          <dd className="mt-1.5">
            <AudienceBars
              split={website.metrics.audienceSplit}
              direction="inline"
              emptyLabel="Not measured yet"
            />
          </dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-muted">
        <span>{nicheName(website.niche)}</span>
        <span aria-hidden="true">&middot;</span>
        {/* The flag with the name beside it, so the card matches the table
            without the name disappearing where there is room for it. */}
        {website.country ? (
          <span className="inline-flex items-center gap-1.5">
            <Flag country={website.country} />
            {countryName(website.country)}
          </span>
        ) : (
          <span>Unknown</span>
        )}
        <LinkTypeList types={website.availableLinkTypes} />
        {/* Nothing renders where nothing has been measured, so a card without
            a Majestic reading looks exactly as it did before. */}
        <FlowMetrics
          trustFlow={website.metrics.trustFlow}
          citationFlow={website.metrics.citationFlow}
        />
      </div>

      {website.topics.length > 0 ? (
        <div className="mt-2">
          <TopicChips topics={website.topics} />
        </div>
      ) : null}

      <div className="mt-4 flex items-center justify-between gap-3">
        <div>
          <span className="tabular text-[17px] font-semibold text-ink">
            {formatPrice(website.headlinePriceMinor)}
          </span>
          {lead ? (
            <span className="ml-1.5 text-[11px] text-muted">{linkTypeLabels[lead.type]}</span>
          ) : null}
          <MatchedNote website={website} query={query} className="mt-0.5 block" />
        </div>
        <div className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href={`/websites/${website.slug}`}>View</Link>
          </Button>
          <AddToOrderButton website={website} />
        </div>
      </div>

      {onToggleExpand && expanded ? (
        <div className="mt-4 border-t border-line pt-4">
          <WebsiteSnippet id={snippetId} website={website} variant="card" />
        </div>
      ) : null}
    </article>
  );
}

/**
 * One figure in the metric strip.
 *
 * Labels along the top of the row, figures along the bottom, rather than each
 * pair stacked where it falls. In the three-up grid a card is about 340px, so
 * "Ref. domains" is the one label that takes two lines - and with the pairs
 * stacked that pushed its figure a line below every other figure, which reads
 * as a column that failed to load rather than a label that wrapped.
 *
 * `justify-between` over a full-height cell does it without reserving a
 * second line everywhere: the grid row is already as tall as its tallest
 * cell, so this only moves what is inside it.
 */
function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col justify-between">
      <dt className="text-[10px] leading-[1.2] font-medium tracking-wide text-muted uppercase">
        {label}
      </dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}
