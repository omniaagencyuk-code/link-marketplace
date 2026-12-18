import { getAdminScopedClient } from '@/lib/supabase/server';
import { isSupabaseEnabled } from '@/lib/supabase/config';
import { AHREFS_MAX_BATCH, isAhrefsConfigured } from '@/lib/ahrefs/config';
import { AhrefsError, batchAnalysis, subscriptionInfo, type AhrefsUsage } from '@/lib/ahrefs/client';
import { appendReading, trendChange } from '@/lib/ahrefs/trend';
import { outranksCountrySource } from '@/lib/types/country';
import type { CountrySource } from '@/lib/types';

/**
 * The tiered Ahrefs refresh.
 *
 * Domain rating and organic traffic go stale, and refreshing every domain on
 * one cadence either costs too much or leaves the best listings out of date.
 * Domains sit in three tiers refreshed at different intervals, and the job
 * spends against a tracked budget rather than hoping.
 *
 * Three things are deliberate about the order of checks in `runRefresh`:
 *
 * 1. The enabled flag is read before anything else, so an off switch means
 *    zero Ahrefs calls and zero units - not "a cheap run".
 * 2. The run is claimed in the database before any work, so a slow run and the
 *    next day's run cannot work the same domains.
 * 3. The budget is checked before every batch, not once at the start, because
 *    the remaining allowance changes as the run spends it.
 *
 * What a call costs is read back from Ahrefs rather than assumed: the price
 * depends on the columns requested, so a configured `units_per_domain` is only
 * ever a forecast. Ahrefs' own usage figure is read before each run too, and
 * preferred to this job's arithmetic when the two disagree - the allowance is
 * shared with everything else on the account.
 *
 * Everything runs as the service role. The cron caller is a machine with no
 * Supabase session, and the tables are admin-only.
 */

export interface RefreshSettings {
  enabled: boolean;
  dryRun: boolean;
  tier1Size: number;
  tier2Size: number;
  tier1IntervalDays: number;
  tier2IntervalDays: number;
  tier3IntervalDays: number;
  /** Forecast only. The real cost is measured, not calculated. */
  unitsPerDomain: number;
  monthlyUnitBudget: number;
  budgetSafetyPct: number;
  billingCycleDay: number;
  batchSize: number;
  maxBatchesPerRun: number;
  projectionWarnPct: number;
  updatedAt: string;
  updatedBy?: string;
}

export interface OverdueCount {
  tier: number;
  overdue: number;
  total: number;
}

export interface RefreshRun {
  id: string;
  status: 'running' | 'completed' | 'skipped' | 'failed';
  reason?: string;
  dryRun: boolean;
  domainsRefreshed: number;
  domainsFailed: number;
  batches: number;
  unitsSpent: number;
  unitsEstimated?: number;
  ahrefsUnitsUsed?: number;
  ahrefsUnitsLimit?: number;
  ahrefsUsageResetAt?: string;
  overdueTier1?: number;
  overdueTier2?: number;
  overdueTier3?: number;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AhrefsUsageSnapshot {
  unitsUsed: number;
  unitsLimit: number | null;
  usageResetAt: string | null;
  observedAt: string;
}

export interface TierPreview {
  tier1: number;
  tier2: number;
  tier3: number;
  projectedMonthlyUnits: number;
  /** What a run stops at: the budget times the safety percentage. */
  ceiling: number;
  budget: number;
  /** Share of the monthly allowance this cadence would consume. */
  percentOfBudget: number;
  /**
   * What the schedule costs today.
   *
   * The number that actually matters is the change, not the absolute. A
   * percentage inside the budget reads as fine; "this quadruples your monthly
   * spend, every month" does not, and that is the same fact.
   */
  currentMonthlyUnits: number;
  /**
   * The schedule cannot be met at all: runs would stop on the budget guard
   * and leave listings permanently overdue. Refused rather than warned about.
   */
  exceedsCeiling: boolean;
  /**
   * Affordable, but past the share the settings already warn about elsewhere.
   * Shown, not refused - wanting the whole inventory on a weekly cadence is a
   * legitimate choice, as long as it is a choice rather than a default nobody
   * read.
   */
  aboveWarnThreshold: boolean;
  warnPct: number;
}

export interface RefreshStatus {
  settings: RefreshSettings | null;
  overdue: OverdueCount[];
  unitsThisCycle: number;
  cycleStart: string | null;
  recentRuns: RefreshRun[];
  ahrefsConfigured: boolean;
  /**
   * What the configured cadences would cost per month at today's inventory,
   * using the measured cost per domain where one exists.
   */
  projectedMonthlyUnits: number;
  /** Measured cost per domain, or null before any live run. */
  unitsPerDomainActual: number | null;
  /** The last live reading from Ahrefs, or null if there has never been one. */
  ahrefsUsage: AhrefsUsageSnapshot | null;
  /** Set when the settings row could not be read, with the reason. */
  settingsError: string | null;
}

const SETTINGS_SELECT =
  'enabled, dry_run, tier1_size, tier2_size, tier1_interval_days, tier2_interval_days, ' +
  'tier3_interval_days, units_per_domain, monthly_unit_budget, budget_safety_pct, ' +
  'billing_cycle_day, batch_size, max_batches_per_run, projection_warn_pct, updated_at, updated_by';

const RUN_SELECT =
  'id, status, reason, dry_run, domains_refreshed, domains_failed, batches, units_spent, ' +
  'units_estimated, ahrefs_units_used, ahrefs_units_limit, ahrefs_usage_reset_at, ' +
  'overdue_tier1, overdue_tier2, overdue_tier3, error, started_at, finished_at';

/* eslint-disable @typescript-eslint/no-explicit-any */
function mapSettings(row: any): RefreshSettings {
  return {
    enabled: row.enabled,
    dryRun: row.dry_run,
    tier1Size: row.tier1_size,
    tier2Size: row.tier2_size,
    tier1IntervalDays: row.tier1_interval_days,
    tier2IntervalDays: row.tier2_interval_days,
    tier3IntervalDays: row.tier3_interval_days,
    unitsPerDomain: row.units_per_domain,
    monthlyUnitBudget: row.monthly_unit_budget,
    budgetSafetyPct: row.budget_safety_pct,
    billingCycleDay: row.billing_cycle_day,
    batchSize: row.batch_size,
    maxBatchesPerRun: row.max_batches_per_run,
    projectionWarnPct: row.projection_warn_pct,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ?? undefined,
  };
}

function mapRun(row: any): RefreshRun {
  return {
    id: row.id,
    status: row.status,
    reason: row.reason ?? undefined,
    dryRun: row.dry_run,
    domainsRefreshed: row.domains_refreshed,
    domainsFailed: row.domains_failed,
    batches: row.batches,
    unitsSpent: row.units_spent,
    unitsEstimated: row.units_estimated ?? undefined,
    ahrefsUnitsUsed: row.ahrefs_units_used ?? undefined,
    ahrefsUnitsLimit: row.ahrefs_units_limit ?? undefined,
    ahrefsUsageResetAt: row.ahrefs_usage_reset_at ?? undefined,
    overdueTier1: row.overdue_tier1 ?? undefined,
    overdueTier2: row.overdue_tier2 ?? undefined,
    overdueTier3: row.overdue_tier3 ?? undefined,
    error: row.error ?? undefined,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? undefined,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * After this, a row still saying "running" is a run that died.
 *
 * A refresh of the whole inventory is ten batches and a few minutes. Half an
 * hour is generous enough that a slow run is never called dead, and short
 * enough that a dead one stops pretending.
 */
const STALE_RUN_MINUTES = 30;

/** Why the last settings read came back empty, for the admin page to show. */
let settingsError: string | null = null;

export const refreshService = {
  async getSettings(): Promise<RefreshSettings | null> {
    if (!isSupabaseEnabled()) return null;
    const supabase = getAdminScopedClient();
    const { data, error } = await supabase
      .from('refresh_settings')
      .select(SETTINGS_SELECT)
      .maybeSingle();

    // A column this build reads that the database has not got yet fails the
    // whole select, and returning null for it would show the admin "settings
    // are not available" - which reads as "not set up" rather than "a
    // migration is missing". Said out loud instead, in the server log and on
    // the page. Nothing here carries a secret.
    if (error) {
      console.warn(`[refresh] could not read settings: ${error.message}`);
      settingsError = error.message;
      return null;
    }

    settingsError = null;
    return data ? mapSettings(data) : null;
  },

  /** Partial update. Only the keys supplied are written. */
  async updateSettings(
    patch: Partial<
      Pick<
        RefreshSettings,
        | 'enabled'
        | 'dryRun'
        | 'tier1Size'
        | 'tier2Size'
        | 'tier1IntervalDays'
        | 'tier2IntervalDays'
        | 'tier3IntervalDays'
        | 'unitsPerDomain'
        | 'monthlyUnitBudget'
        | 'budgetSafetyPct'
        | 'billingCycleDay'
        | 'batchSize'
        | 'maxBatchesPerRun'
        | 'projectionWarnPct'
      >
    >,
    updatedBy?: string,
  ): Promise<RefreshSettings | null> {
    if (!isSupabaseEnabled()) return null;

    const row: Record<string, unknown> = { updated_by: updatedBy ?? null };
    const put = (key: string, value: unknown) => {
      if (value !== undefined) row[key] = value;
    };

    put('enabled', patch.enabled);
    put('dry_run', patch.dryRun);
    put('tier1_size', patch.tier1Size);
    put('tier2_size', patch.tier2Size);
    put('tier1_interval_days', patch.tier1IntervalDays);
    put('tier2_interval_days', patch.tier2IntervalDays);
    put('tier3_interval_days', patch.tier3IntervalDays);
    put('units_per_domain', patch.unitsPerDomain);
    put('monthly_unit_budget', patch.monthlyUnitBudget);
    put('budget_safety_pct', patch.budgetSafetyPct);
    put('billing_cycle_day', patch.billingCycleDay);
    put('batch_size', patch.batchSize);
    put('max_batches_per_run', patch.maxBatchesPerRun);
    put('projection_warn_pct', patch.projectionWarnPct);

    const supabase = getAdminScopedClient();
    const { data, error } = await supabase
      .from('refresh_settings')
      .update(row)
      .eq('id', true)
      .select(SETTINGS_SELECT)
      .maybeSingle();

    if (error) throw new Error(`Could not update refresh settings: ${error.message}`);
    return data ? mapSettings(data) : null;
  },

  /**
   * What assigning tiers would do, before it is done.
   *
   * The sizes ship at 3,000 and 6,000, and the inventory is 3,472 listings -
   * so every one of them ranks inside those two bands and the button puts
   * nothing on the monthly cadence at all. Measured at that size and the 90
   * units a domain the job really costs, that is 1,248,172 units a month
   * against 312,480 for the cadence it sits on today: four times the spend,
   * and under both of the guards that already exist.
   *
   * The preview mirrors the assignment exactly, including that locked
   * listings are left out of the ranking and keep the tier they have. It is
   * checked against the real assignment rather than assumed to match.
   */
  async previewTiers(
    tier1Size: number,
    tier2Size: number,
  ): Promise<TierPreview | null> {
    if (!isSupabaseEnabled()) return null;

    const supabase = getAdminScopedClient();
    const { data, error } = await supabase.rpc('ahrefs_tier_preview', {
      p_tier1_size: Math.max(0, Math.floor(tier1Size)),
      p_tier2_size: Math.max(0, Math.floor(tier2Size)),
    });
    if (error) throw new Error(`Could not preview tiers: ${error.message}`);

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return null;

    const settings = await refreshService.getSettings();
    /*
      The same ceiling a run stops at.

      "Too expensive" is not a judgement about money here - it is the point
      past which the schedule cannot keep up, because every run would stop on
      the budget guard and leave domains permanently overdue. Preferring the
      live reading matters because the account is shared and the configured
      budget is only a fallback.
    */
    const live = await readUsage().catch(() => null);
    const budget = live?.unitsLimit ?? settings?.monthlyUnitBudget ?? 0;
    const safetyPct = settings?.budgetSafetyPct ?? 90;
    const ceiling = Math.floor((budget * safetyPct) / 100);
    const projected = Number(row.projected_units ?? 0);

    const { data: currentProjection } = await supabase.rpc('ahrefs_projected_monthly_units');
    const currentMonthlyUnits = Number(currentProjection ?? 0);

    const warnPct = settings?.projectionWarnPct ?? 85;
    const percentOfBudget = budget > 0 ? Math.round((projected / budget) * 100) : 0;

    return {
      tier1: Number(row.tier1 ?? 0),
      tier2: Number(row.tier2 ?? 0),
      tier3: Number(row.tier3 ?? 0),
      projectedMonthlyUnits: projected,
      ceiling,
      budget,
      percentOfBudget,
      currentMonthlyUnits,
      // Not a warning: a schedule that cannot be met is a schedule that leaves
      // the marketplace showing stale figures while spending the whole budget.
      exceedsCeiling: ceiling > 0 && projected > ceiling,
      aboveWarnThreshold: budget > 0 && percentOfBudget >= warnPct,
      warnPct,
    };
  },

  /** Recalculate every unlocked domain's tier from its current rank. */
  async assignTiers(): Promise<{ tier1: number; tier2: number; tier3: number } | null> {
    if (!isSupabaseEnabled()) return null;
    const supabase = getAdminScopedClient();
    const { data, error } = await supabase.rpc('assign_ahrefs_tiers');
    if (error) throw new Error(`Could not assign tiers: ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? { tier1: row.tier1, tier2: row.tier2, tier3: row.tier3 } : null;
  },

  /** Everything the admin page and the status endpoint need, in one read. */
  /**
   * The run in progress, if there is one.
   *
   * A run older than the stale window is not reported as live: a process
   * killed half way leaves its row saying "running" for ever, and a progress
   * bar that never moves is worse than none.
   */
  async liveRun(): Promise<LiveRun | null> {
    if (!isSupabaseEnabled()) return null;
    const supabase = getAdminScopedClient();

    const { data } = await supabase
      .from('refresh_runs')
      .select('id, started_at, domains_total, domains_refreshed, domains_failed, batches, units_spent, dry_run')
      .eq('status', 'running')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) return null;
    const row = data as Record<string, unknown>;

    const startedAt = String(row.started_at);
    const ageMinutes = (Date.now() - new Date(startedAt).getTime()) / 60_000;
    if (ageMinutes > STALE_RUN_MINUTES) return null;

    return {
      id: String(row.id),
      startedAt,
      total: typeof row.domains_total === 'number' ? row.domains_total : null,
      refreshed: Number(row.domains_refreshed ?? 0),
      failed: Number(row.domains_failed ?? 0),
      batches: Number(row.batches ?? 0),
      unitsSpent: Number(row.units_spent ?? 0),
      dryRun: Boolean(row.dry_run),
    };
  },

  async getStatus(): Promise<RefreshStatus> {
    const base: RefreshStatus = {
      settings: null,
      overdue: [],
      unitsThisCycle: 0,
      cycleStart: null,
      recentRuns: [],
      ahrefsConfigured: isAhrefsConfigured(),
      projectedMonthlyUnits: 0,
      unitsPerDomainActual: null,
      ahrefsUsage: null,
      settingsError: null,
    };
    if (!isSupabaseEnabled()) return base;

    const supabase = getAdminScopedClient();
    const [settings, overdue, units, cycleStart, runs, projected, perDomain, usage] =
      await Promise.all([
        refreshService.getSettings(),
        supabase.rpc('ahrefs_overdue_counts'),
        supabase.rpc('ahrefs_units_this_cycle'),
        supabase.rpc('ahrefs_cycle_start'),
        supabase
          .from('refresh_runs')
          .select(RUN_SELECT)
          .order('started_at', { ascending: false })
          .limit(10),
        // Both of these count live rows and measured costs, so the figure on
        // the page is about the inventory as it is now, not as it was assumed.
        supabase.rpc('ahrefs_projected_monthly_units'),
        supabase.rpc('ahrefs_units_per_domain_actual'),
        supabase.rpc('ahrefs_latest_usage'),
      ]);

    const usageRow = (Array.isArray(usage.data) ? usage.data[0] : usage.data) as
      | {
          units_used: number | null;
          units_limit: number | null;
          usage_reset_at: string | null;
          observed_at: string;
        }
      | null
      | undefined;

    return {
      ...base,
      settings,
      settingsError,
      overdue: ((overdue.data ?? []) as { tier: number; overdue: number; total: number }[]).map(
        (row) => ({ tier: row.tier, overdue: Number(row.overdue), total: Number(row.total) }),
      ),
      unitsThisCycle: typeof units.data === 'number' ? units.data : 0,
      cycleStart: typeof cycleStart.data === 'string' ? cycleStart.data : null,
      recentRuns: ((runs.data ?? []) as unknown[]).map(mapRun),
      projectedMonthlyUnits: Number(projected.data ?? 0) || 0,
      unitsPerDomainActual:
        perDomain.data == null ? null : Number(perDomain.data) || null,
      ahrefsUsage:
        usageRow && usageRow.units_used != null
          ? {
              unitsUsed: Number(usageRow.units_used),
              unitsLimit: usageRow.units_limit == null ? null : Number(usageRow.units_limit),
              usageResetAt: usageRow.usage_reset_at,
              observedAt: usageRow.observed_at,
            }
          : null,
    };
  },
};

/**
 * A run that is happening right now, for a screen to follow.
 *
 * Read from the row rather than held anywhere, so it is the same answer for
 * the person who started it, the person who reloaded the page, and the
 * scheduled run nobody started at all.
 */
export interface LiveRun {
  id: string;
  startedAt: string;
  /** Null on runs recorded before the denominator was tracked. */
  total: number | null;
  refreshed: number;
  failed: number;
  batches: number;
  unitsSpent: number;
  dryRun: boolean;
}

export interface RunOutcome {
  status: 'completed' | 'skipped' | 'failed';
  reason?: string;
  domainsRefreshed: number;
  domainsFailed: number;
  batches: number;
  unitsSpent: number;
  dryRun: boolean;
  runId?: string;
}

/** Close a run row out with its totals and the outstanding counts. */
async function finishRun(
  runId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const supabase = getAdminScopedClient();
  const { data: overdue } = await supabase.rpc('ahrefs_overdue_counts');
  const byTier = new Map(
    ((overdue ?? []) as { tier: number; overdue: number }[]).map((row) => [
      row.tier,
      Number(row.overdue),
    ]),
  );

  await supabase
    .from('refresh_runs')
    .update({
      ...patch,
      overdue_tier1: byTier.get(1) ?? 0,
      overdue_tier2: byTier.get(2) ?? 0,
      overdue_tier3: byTier.get(3) ?? 0,
      finished_at: new Date().toISOString(),
    })
    .eq('id', runId);
}

/**
 * One scheduled run.
 *
 * Safe to call daily whatever the settings say. When the job is off it does
 * nothing and records that it did nothing, which is what makes the schedule
 * itself testable before any money is at stake.
 */
export interface RunOptions {
  /**
   * Refresh one tier only, or every tier when absent.
   *
   * The nightly job never passes one: it takes whatever is due, in tier order,
   * which is what a schedule should do. This is for a person at the screen
   * deciding how to spend the month - five hundred overdue tier 3 domains is
   * tens of thousands of units, and before this the only way to refresh a
   * cheaper slice was to wait.
   */
  tier?: 1 | 2 | 3;
}

export async function runRefresh(options: RunOptions = {}): Promise<RunOutcome> {
  const idle = { domainsRefreshed: 0, domainsFailed: 0, batches: 0, unitsSpent: 0 };

  if (!isSupabaseEnabled()) {
    return { status: 'skipped', reason: 'Database not connected', dryRun: false, ...idle };
  }

  const settings = await refreshService.getSettings();
  if (!settings) {
    return { status: 'skipped', reason: 'No refresh settings row', dryRun: false, ...idle };
  }

  // The master switch, checked before anything else. Nothing below this line
  // costs a unit, and nothing above it talks to Ahrefs.
  if (!settings.enabled) {
    return { status: 'skipped', reason: 'Refresh disabled, skipping', dryRun: settings.dryRun, ...idle };
  }

  const supabase = getAdminScopedClient();

  // Claim the run. A null id means another run holds it.
  const { data: runId, error: claimError } = await supabase.rpc('start_refresh_run', {
    p_dry_run: settings.dryRun,
  });
  if (claimError) {
    return { status: 'failed', reason: claimError.message, dryRun: settings.dryRun, ...idle };
  }
  if (!runId) {
    return {
      status: 'skipped',
      reason: 'A previous run is still in progress',
      dryRun: settings.dryRun,
      ...idle,
    };
  }

  const id = runId as string;

  try {
    if (!settings.dryRun && !isAhrefsConfigured()) {
      await finishRun(id, { status: 'skipped', reason: 'AHREFS_API_TOKEN is not set' });
      return {
        status: 'skipped',
        reason: 'AHREFS_API_TOKEN is not set',
        dryRun: false,
        runId: id,
        ...idle,
      };
    }

    // ------------------------------------------------ what a domain costs
    //
    // Measured where there is evidence, configured where there is not. The
    // configured figure is a forecast: Ahrefs prices a call by the columns it
    // is asked for, so it goes stale the moment the request changes.
    const { data: measured } = await supabase.rpc('ahrefs_units_per_domain_actual');
    let unitCost =
      measured == null || !Number.isFinite(Number(measured)) || Number(measured) <= 0
        ? settings.unitsPerDomain
        : Number(measured);

    // --------------------------------------- what Ahrefs says has been spent
    //
    // Free to ask, and it covers every consumer of the allowance rather than
    // this job alone. Where it disagrees with the run history, Ahrefs wins:
    // the run history only knows about runs, and the account is shared.
    const live = await readUsage();
    if (live) {
      await supabase
        .from('refresh_runs')
        .update({
          ahrefs_units_used: live.unitsUsed,
          ahrefs_units_limit: live.unitsLimit,
          ahrefs_usage_reset_at: live.resetDate,
        })
        .eq('id', id);

      // Ahrefs also knows when the allowance resets, and the configured day
      // was a guess. Aligning it keeps this job's own cycle total covering the
      // same period as the account's - the settings row defaulted to the 1st
      // against a real reset on the 7th. Days past the 28th are left alone;
      // there is no such day in February.
      const resetDay = live.resetDate ? new Date(live.resetDate).getUTCDate() : null;
      if (resetDay && resetDay <= 28 && resetDay !== settings.billingCycleDay) {
        await refreshService.updateSettings({ billingCycleDay: resetDay }, 'ahrefs');
      }
    }

    const { data: spentSoFar } = await supabase.rpc('ahrefs_units_this_cycle');
    const ownSpend = typeof spentSoFar === 'number' ? spentSoFar : 0;
    const alreadySpent = live?.unitsUsed ?? ownSpend;
    const budget = live?.unitsLimit ?? settings.monthlyUnitBudget;
    const ceiling = Math.floor((budget * settings.budgetSafetyPct) / 100);

    if (alreadySpent >= ceiling) {
      const reason = `Budget guard: ${alreadySpent} of ${ceiling} units already spent this cycle`;
      await finishRun(id, { status: 'skipped', reason });
      return { status: 'skipped', reason, dryRun: settings.dryRun, runId: id, ...idle };
    }

    const batchSize = Math.min(settings.batchSize, AHREFS_MAX_BATCH);
    const costPerBatch = Math.ceil(batchSize * unitCost);

    // How many batches the remaining allowance affords, capped by the
    // per-run ceiling so one run cannot drain the month.
    const affordable = Math.floor((ceiling - alreadySpent) / Math.max(1, costPerBatch));
    const batchBudget = Math.min(affordable, settings.maxBatchesPerRun);

    if (batchBudget < 1) {
      const reason = `Budget guard: ${ceiling - alreadySpent} units left, a batch costs about ${costPerBatch}`;
      await finishRun(id, { status: 'skipped', reason });
      return { status: 'skipped', reason, dryRun: settings.dryRun, runId: id, ...idle };
    }

    /*
      How many are due, counted rather than measured from a page.

      This used to ask `ahrefs_due_domains` for `batchBudget * batchSize` -
      four thousand - and take the length of what came back as the plan.
      PostgREST caps a set-returning function at a thousand rows and says
      nothing about it, so every run since this was written refreshed at most
      a thousand domains and then reported itself completed. On an inventory
      of three and a half thousand that is a quarter of the job, silently, and
      it looked like a finished run every time.

      The count comes from the counts function now, and the domains are
      fetched a batch at a time inside the loop, where a hundred rows is
      nowhere near the ceiling.
    */
    const { data: overdueRows, error: countError } = await supabase.rpc('ahrefs_overdue_counts');
    if (countError) throw new Error(countError.message);

    const totalDue = ((overdueRows ?? []) as { tier: number; overdue: number }[])
      .filter((row) => options.tier == null || Number(row.tier) === options.tier)
      .reduce((total, row) => total + Number(row.overdue ?? 0), 0);

    const plannedTotal = Math.min(totalDue, batchBudget * batchSize);

    if (plannedTotal === 0) {
      const nothing = options.tier ? `Nothing due in tier ${options.tier}` : 'Nothing due';
      await finishRun(id, { status: 'completed', reason: nothing });
      return { status: 'completed', reason: nothing, dryRun: settings.dryRun, runId: id, ...idle };
    }

    // Dry run stops here: the selection has been proved without spending.
    if (settings.dryRun) {
      const estimate = Math.ceil(plannedTotal * unitCost);
      const reason =
        `Dry run: would refresh ${plannedTotal} domains in ` +
        `${Math.ceil(plannedTotal / batchSize)} batches ` +
        `for about ${estimate} units`;
      await finishRun(id, {
        status: 'completed',
        reason,
        batches: 0,
        units_spent: 0,
        units_estimated: estimate,
      });
      return { status: 'completed', reason, dryRun: true, runId: id, ...idle };
    }

    let refreshed = 0;
    let failed = 0;
    /** Ahrefs returned nothing. These are what 0102 backs off. */
    let noData = 0;
    /** Ahrefs answered and the row would not take it. These cost units for nothing. */
    let writeFailed = 0;
    /** The miss counter itself would not write, which would make 0102 inert. */
    let counterFailed = 0;
    let firstFailure: string | null = null;
    let batches = 0;
    let units = 0;
    let estimated = 0;
    const takenAt = new Date();
    const now = takenAt.toISOString();

    /*
      The denominator, written before the first batch.

      The row this run lives in used to be touched twice - once at the start
      and once at the end - so for the whole of the middle it said "running"
      and nothing else. Nine hundred and fifty domains is ten batches and
      several minutes of that, and somebody watching had the same information
      as somebody who had closed the tab.
    */
    await supabase
      .from('refresh_runs')
      .update({ domains_total: plannedTotal })
      .eq('id', id);

    /*
      Every domain this run has already sent to Ahrefs.

      A domain Ahrefs had no data for is deliberately left unstamped so it
      stays due and is tried again another day - which means the next fetch
      hands it straight back. Without this set the loop would re-send the same
      failures until the budget ran out.
    */
    const attempted = new Set<string>();

    while (batches < batchBudget) {
      /*
        The next batch, fetched now rather than planned at the start.

        A hundred rows is far below PostgREST's thousand-row ceiling, and the
        domains just processed have been stamped so they no longer come back.
        Asked for three batches' worth and cut to one, so a batch where half
        the domains failed is still refilled rather than shrinking for the
        rest of the run.
      */
      const { data: page, error: dueError } = await supabase.rpc('ahrefs_due_domains', {
        p_limit: Math.min(1000, batchSize * 3),
        // Null is every tier, which is what the schedule wants and what the
        // one-argument form of this function did.
        p_tier: options.tier ?? null,
      });
      if (dueError) throw new Error(dueError.message);

      const slice = ((page ?? []) as { id: string; domain: string; tier: number }[])
        .filter((entry) => !attempted.has(entry.id))
        .slice(0, batchSize);

      // Nothing left, or nothing left that this run has not already tried.
      if (slice.length === 0) break;
      for (const entry of slice) attempted.add(entry.id);

      const expected = Math.ceil(slice.length * unitCost);

      // Re-checked before every batch: the allowance shrinks as the run
      // spends it, and one check at the start would be a check of the past.
      // `unitCost` is corrected from the previous batch's real cost, so a
      // forecast that was wrong is only wrong once.
      if (alreadySpent + units + expected > ceiling) break;

      const result = await batchAnalysis(slice.map((entry) => entry.domain));

      batches += 1;
      estimated += expected;
      // Ahrefs bills for every target sent, including ones it had no data
      // for. Its reported cost is used where it gave one; the estimate is the
      // fallback, so an unreported cost is never recorded as free.
      const spent = result.unitsCost ?? expected;
      units += spent;
      if (result.unitsCost != null && slice.length > 0 && result.unitsCost > 0) {
        unitCost = result.unitsCost / slice.length;
      }

      /*
        The country each listing holds for this batch, and where it came from.

        Two uses. An audience share is only ever written against the market the
        listing actually claims - and the measured breakdown is what establishes
        that market in the first place, for every listing whose country was not
        chosen by a person. `country_source` is what keeps those apart.
      */
      /*
        The series comes back on this query rather than on one of its own.

        It is the same hundred ids, already being read for the country, so
        carrying two more columns is free where a second round trip per batch
        would not be - and this is the loop that was already the reason a
        whole-inventory run could not finish in one invocation.
      */
      const { data: countryRows } = await supabase
        .from('websites')
        .select('id, country_code, country_source, traffic_trend, traffic_trend_month, ahrefs_misses')
        .in(
          'id',
          slice.map((entry) => entry.id),
        );
      const rowsById = new Map(
        (
          (countryRows ?? []) as {
            id: string;
            country_code: string | null;
            country_source: CountrySource | null;
            traffic_trend: number[] | null;
            traffic_trend_month: string | null;
            ahrefs_misses: number | null;
          }[]
        ).map((row) => [row.id, row]),
      );
      /*
        What each domain's miss counter already says, so a miss can add one
        to it. Read from the rows this loop was fetching anyway rather than
        with a round trip of its own.
      */
      const missesById = new Map(
        [...rowsById.values()].map((row) => [row.id, Number(row.ahrefs_misses ?? 0)]),
      );

      const countryById = new Map(
        [...rowsById.values()].map((row) => [
          row.id,
          { code: row.country_code ?? undefined, source: row.country_source ?? undefined },
        ]),
      );

      /*
        Twelve writes at a time, not one.

        These were sequential: a hundred round trips to Supabase per batch,
        each a few tens of milliseconds, which is seconds of waiting per batch
        and minutes across an inventory. It was the biggest reason a
        whole-inventory run could not finish inside one invocation.

        Twelve rather than all hundred because this is a connection pool the
        site is also using, and a burst of a hundred concurrent updates is how
        a refresh starts showing up in page loads.
      */
      const WRITE_AT_ONCE = 12;

      for (let start = 0; start < slice.length; start += WRITE_AT_ONCE) {
        const group = slice.slice(start, start + WRITE_AT_ONCE);

        const outcomes = await Promise.all(
          group.map(async (entry) => {
            const metrics = result.metrics.get(entry.domain);
            if (!metrics) {
              /*
                Still unstamped, so it stays due rather than being recorded as
                fresh with no new data - but counted, so it stops coming back
                every night for ever.

                The same forty-odd domains failed on ten consecutive runs at
                around 40 units each, about 2,000 a night, buying nothing.
                `ahrefs_due_domains` holds a domain back for a window that
                doubles with each consecutive miss and caps at thirty days;
                0102 has the table and the reasoning. All that happens here is
                the counting, and `last_ahrefs_refresh_at` is deliberately not
                among the columns written - the day we last got data is a
                different fact from the day we last asked.
              */
              const { error: missError } = await supabase
                .from('websites')
                .update({
                  ahrefs_misses: (missesById.get(entry.id) ?? 0) + 1,
                  ahrefs_last_miss_at: now,
                })
                .eq('id', entry.id);

              return missError
                ? { ok: false as const, kind: 'counter' as const, why: `${entry.domain}: ${missError.message}` }
                : { ok: false as const, kind: 'no-data' as const };
            }

            const { error } = await supabase
              .from('websites')
              .update({
                domain_rating: metrics.domainRating,
                organic_traffic: metrics.organicTraffic,
                /*
                  Referring domains, which this never wrote.

                  Domain rating and traffic updated on every run while the backlink
                  count kept whatever the CSV import left in it - zero for most -
                  so a refreshed listing read as a site with real traffic and no
                  backlinks at all, and the marketplace filters on that column.

                  Written only when Ahrefs reported one. A reading it did not give
                  is not a reading of zero, which is the same rule that decides
                  whether the row is written at all.
                */
                ...(metrics.referringDomains == null
                  ? {}
                  : { referring_domains: metrics.referringDomains }),
                // Same rule: a reading Ahrefs did not give is not a reading of
                // zero, and this column is shown on the card.
                ...(metrics.organicKeywords == null
                  ? {}
                  : { organic_keywords: metrics.organicKeywords }),
                last_ahrefs_refresh_at: now,
                /*
                  One success clears the backoff outright rather than easing
                  it. A domain that answered is not a domain that is nearly
                  working, and leaving a residue would hold back a site that
                  had just been indexed.
                */
                ahrefs_misses: 0,
                ahrefs_last_miss_at: null,
                ...audiencePatch(metrics, countryById.get(entry.id)),
                ...trendPatch(rowsById.get(entry.id), metrics.organicTraffic, takenAt),
              })
              .eq('id', entry.id);

            return error
              ? { ok: false as const, kind: 'write' as const, why: `${entry.domain}: ${error.message}` }
              : { ok: true as const };
          }),
        );

        /*
          Why a domain failed, not just that it did.

          `return !error` threw the reason away at the one moment it existed,
          and that is why a count of 46 to 70 failures a night sat on the
          screen for months saying nothing. Worse, it made two completely
          different things look identical: a domain Ahrefs has no data for -
          which 0102 backs off - and a domain whose row we could not write,
          which 0102 does nothing about and which means we paid Ahrefs for a
          reading and then dropped it.

          Three counts and the first message, which is enough to tell them
          apart from the log line without reading the database.
        */
        for (const outcome of outcomes) {
          if (outcome.ok) {
            refreshed += 1;
            continue;
          }

          failed += 1;
          if (outcome.kind === 'no-data') {
            noData += 1;
          } else if (outcome.kind === 'write') {
            writeFailed += 1;
            firstFailure ??= `write ${outcome.why}`;
          } else {
            counterFailed += 1;
            firstFailure ??= `counter ${outcome.why}`;
          }
        }
      }

      /*
        Progress, after each batch rather than at the end.

        One write per hundred domains, which is nothing beside the hundred
        updates just made - and it is what lets a screen say "400 of 950"
        instead of a spinner. It survives a reload too, because it is in the
        row rather than in a component's state: the run is the same run
        whether or not anybody is looking at it.
      */
      await supabase
        .from('refresh_runs')
        .update({
          domains_refreshed: refreshed,
          domains_failed: failed,
          batches,
          units_spent: units,
          error: firstFailure,
        })
        .eq('id', id);
    }

    const scope = options.tier ? ` in tier ${options.tier}` : '';
    /*
      What was due when the run started, not what it managed to attempt. A run
      that stops on its budget should say so by the numbers rather than
      redefining the denominator to whatever it got through - which is how a
      run capped at a thousand reported itself as having refreshed everything.
    */
    /*
      The breakdown goes in the sentence, not only in a column.

      `Refreshed 2007 of 2059 due` with `failed=52` beside it was true and
      useless: it could not say whether those 52 were domains Ahrefs has
      nothing for or domains whose row we failed to write, and those want
      opposite fixes. Naming the split is what turns the next run into an
      answer instead of another count.
    */
    const split = [
      noData ? `${noData} no data` : null,
      writeFailed ? `${writeFailed} would not write` : null,
      counterFailed ? `${counterFailed} counter failed` : null,
    ].filter(Boolean);
    const reason =
      `Refreshed ${refreshed} of ${totalDue} due${scope}` +
      (split.length ? ` - ${failed} failed: ${split.join(', ')}` : '');

    await finishRun(id, {
      status: 'completed',
      domains_refreshed: refreshed,
      domains_failed: failed,
      batches,
      units_spent: units,
      units_estimated: estimated,
      error: firstFailure,
      reason,
    });

    if (firstFailure) {
      // In the log as well as the row, so the next run can be read without
      // opening the database - which is what this whole episode cost.
      console.error(`[ahrefs-refresh] first failure - ${firstFailure.slice(0, 300)}`);
    }

    return {
      status: 'completed',
      reason,
      domainsRefreshed: refreshed,
      domainsFailed: failed,
      batches,
      unitsSpent: units,
      dryRun: false,
      runId: id,
    };
  } catch (error) {
    const message =
      error instanceof AhrefsError || error instanceof Error
        ? error.message
        : 'Refresh failed';
    // The run is closed out rather than left claimed, so tomorrow's run is not
    // blocked by today's failure.
    await finishRun(id, { status: 'failed', error: message });
    return { status: 'failed', reason: message, dryRun: settings.dryRun, runId: id, ...idle };
  }
}

/**
 * Ahrefs' own view of the allowance, or null.
 *
 * A cross-check, not a dependency: if Ahrefs cannot be reached the run carries
 * on against the run history rather than refusing to work. Never throws, and
 * never logs the token.
 */
async function readUsage(): Promise<AhrefsUsage | null> {
  if (!isAhrefsConfigured()) return null;
  try {
    const usage = await subscriptionInfo();
    return usage.unitsUsed == null ? null : usage;
  } catch {
    return null;
  }
}

/**
 * Audience columns derived from the Ahrefs country breakdown.
 *
 * Shares are worked out from traffic rather than reported as percentages, so
 * they cannot contradict the traffic figure beside them. The denominator is
 * the larger of total organic traffic and the sum of the countries returned -
 * the top three cannot add up to more than the whole.
 *
 * `top_country_share` is the share of the market the listing claims. When the
 * breakdown came back and that market is not in it, the old figure is cleared
 * rather than left standing: a listing that said "78% of the audience is based
 * in the United Kingdom" with no measurable UK traffic is the exact claim this
 * is meant to stop.
 *
 * And the breakdown establishes the market. Ahrefs reports which countries a
 * domain's traffic actually comes from, which is a better answer to "what market
 * is this publisher in" than anything short of the publisher saying so - so the
 * largest share becomes the listing's country, and the marketplace can filter on
 * a measurement rather than on a default. The country a person chose is never
 * touched; see `outranksCountrySource`.
 */
/**
 * One more monthly reading on a listing's traffic series.
 *
 * The reading is free: `org_traffic` is already on the batch this refresh
 * just paid for, and until now it was written to `organic_traffic` and
 * discarded. Buying the same history from `site-explorer/metrics-history`
 * was measured at 143 units a domain, which is 1.74 million units for the
 * inventory against a two million unit monthly allowance - see the note on
 * `src/lib/ahrefs/trend.ts`.
 *
 * Nothing is written when Ahrefs gave no traffic reading. A refresh that
 * could not measure the site must not record a zero, which is the same rule
 * the referring domain and keyword columns follow two lines up: a reading
 * nobody took is not a reading of zero, and on a chart it is a cliff.
 *
 * `traffic_change_pct` is written beside the series because the panel needs
 * both - `hasTrend` wants a series *and* a figure - so a series written
 * without it would still read "Not recorded". It is null until there are two
 * readings, which is honest: one reading is not a change.
 */
export function trendPatch(
  row: { traffic_trend: number[] | null; traffic_trend_month: string | null } | undefined,
  traffic: number | null | undefined,
  takenAt: Date,
): Record<string, unknown> {
  if (traffic == null) return {};

  const { trend, month } = appendReading(
    row?.traffic_trend ?? [],
    row?.traffic_trend_month ?? null,
    traffic,
    takenAt,
  );
  const change = trendChange(trend);

  return {
    traffic_trend: trend,
    traffic_trend_month: month,
    traffic_change_pct: change?.pct ?? null,
  };
}

export function audiencePatch(
  metrics: { organicTraffic: number; topCountries: { country: string; traffic: number }[] },
  held: { code?: string; source?: CountrySource } | undefined,
): Record<string, unknown> {
  if (metrics.topCountries.length === 0) return {};

  const summed = metrics.topCountries.reduce((total, entry) => total + entry.traffic, 0);
  const denominator = Math.max(metrics.organicTraffic, summed);
  if (denominator <= 0) return {};

  const split = metrics.topCountries.map((entry) => ({
    country: entry.country,
    share: Math.round((entry.traffic / denominator) * 100),
    traffic: entry.traffic,
  }));

  /*
    The market, measured. `topCountries` arrives sorted by traffic, so the first
    entry is the largest share.

    Written only where a measurement may replace what is held - so a country an
    administrator set stands, and one guessed from a domain suffix gives way.
    Where it is written, `top_country_share` is the share of that same country,
    because the two have to be about the same place.
  */
  const measured = split[0]?.country;
  const takesMeasured = measured !== undefined && outranksCountrySource('measured', held?.source);

  const country = takesMeasured ? measured : held?.code;
  const own = country
    ? split.find((entry) => entry.country === country.toUpperCase())
    : undefined;

  return {
    audience_split: split,
    top_country_share: own?.share ?? null,
    ...(takesMeasured ? { country_code: measured, country_source: 'measured' } : {}),
  };
}
