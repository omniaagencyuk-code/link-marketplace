/*
  Forty-three listings had been failing their refresh every night since
  whenever they grew.

  `traffic_change_pct` was `numeric(5,1)`, which holds ±9999.9 - a hundredfold
  increase and no more. `trendChange` divides by the first reading in the
  trend and multiplies by a hundred, with no ceiling, so a site that went
  from 20 monthly visits to 50,000 produces 249,900.0 and Postgres refuses
  the row:

      numeric field overflow
      DETAIL: A field with precision 5, scale 1 must round to an absolute
      value less than 10^4.

  The whole update is rejected, not just that column. So domain rating,
  traffic, referring domains, keywords and the audience split were all
  thrown away too, every night, for those listings - and because the
  refresh deliberately leaves a failed domain unstamped so it stays due,
  they came back the next night and failed again. The first reading in the
  trend never changes, so nothing about waiting could ever fix it.

  It cost about 40 Ahrefs units a domain a night, roughly 2,000, for data
  that was fetched, paid for and dropped. On 19 December: 47 refreshed, 43
  would not write, 3,770 units.

  Widened rather than clamped. A clamp would store 9999.9 for a site that
  grew 2,499 times over, which is a number nobody computed - and this
  column is read as a measurement. Twelve digits covers a site going from
  one visit to a hundred million, which is past anything real.

  What this is not: 0102's backoff. That counts domains Ahrefs has no data
  for, and these are domains Ahrefs answered about perfectly well. The
  backoff never fired for them because they never took that branch, which
  is how `ahrefs_backoff_counts()` came back empty and gave this away.

  Additive and safe in either deploy order. Widening a numeric's precision
  rejects nothing that was accepted before, and no application code
  changes: the writer already sends the real figure and was simply being
  refused.
*/

alter table public.websites
  alter column traffic_change_pct type numeric(12, 1);

comment on column public.websites.traffic_change_pct is
  'Change across the stored trend, as a percentage. numeric(12,1) because the figure is unbounded: a site growing from a handful of visits produces six figures, and numeric(5,1) rejected the whole row - see 0103.';
