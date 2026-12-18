import type { OrderLine } from '@/lib/buying/order-lines';

/**
 * What an order costs, what it sells for, and what is left.
 *
 * Two rules decide the shape of this, and they pull against each other.
 *
 * A stored cost is never converted. `website_commercials.cost_currency`
 * exists because 0019 refuses to turn a publisher's euros into pounds and
 * keep only the pounds, and 0098 refuses to report a median across
 * currencies at all - "a figure nobody quoted". So every line keeps its own
 * currency and the totals below are per currency, never added together.
 *
 * But a margin is a subtraction, and a subtraction needs one currency. So
 * the margin is converted, the way `rankOffers` converts to compare two
 * offers - and it says so. The converted figures sit beside the per-currency
 * ones rather than replacing them, and a line whose currency has no rate
 * contributes to neither margin nor base total, instead of silently
 * contributing zero.
 *
 * Rates in, like `rankOffers(offers, rates)`, so this stays pure and the
 * caller owns where they came from and how old they are.
 */

export interface OrderTotals {
  lines: number;
  /** Cost per currency, unconverted. The figures somebody actually owes. */
  costByCurrency: Record<string, number>;
  /** Sell per currency, unconverted. */
  sellByCurrency: Record<string, number>;
  /** How many lines carry a sell price at all. */
  priced: number;
  /** Converted, for the arithmetic a single number needs. Null when nothing could be. */
  costInBase: number | null;
  sellInBase: number | null;
  marginInBase: number | null;
  /** Margin over sell, as a percentage. Null where either side is unknown. */
  marginPct: number | null;
  /**
   * Currencies in the order that no rate covered.
   *
   * Named rather than counted, because the answer to "why is the margin less
   * than I expected" is usually one of these and a count cannot say which.
   */
  unconverted: string[];
}

const add = (into: Record<string, number>, currency: string, minor: number): void => {
  into[currency] = (into[currency] ?? 0) + minor;
};

/**
 * `rates` maps a currency to what one unit of it is worth in the base
 * currency, which is the shape `fxService.rateMap()` already returns and
 * `rankOffers` already reads.
 */
export function orderTotals(lines: readonly OrderLine[], rates: Map<string, number>): OrderTotals {
  const costByCurrency: Record<string, number> = {};
  const sellByCurrency: Record<string, number> = {};
  const missing = new Set<string>();

  let costInBase = 0;
  let sellInBase = 0;
  let priced = 0;
  let anyCost = false;
  let anySell = false;

  for (const line of lines) {
    add(costByCurrency, line.costCurrency, line.costMinor);

    const costRate = rates.get(line.costCurrency.toUpperCase());
    if (costRate === undefined) {
      missing.add(line.costCurrency);
    } else {
      costInBase += line.costMinor * costRate;
      anyCost = true;
    }

    if (line.sellMinor == null || line.sellCurrency == null) continue;
    priced += 1;
    add(sellByCurrency, line.sellCurrency, line.sellMinor);

    const sellRate = rates.get(line.sellCurrency.toUpperCase());
    if (sellRate === undefined) {
      missing.add(line.sellCurrency);
    } else {
      sellInBase += line.sellMinor * sellRate;
      anySell = true;
    }
  }

  /*
    A margin only where both halves are known.

    Not "cost converted minus whatever sell we could convert": an order where
    half the lines are priced would report the full cost against half the
    revenue and look like it loses money. Both sides have to be complete, so
    the margin is withheld unless every line carries a sell price and every
    currency in the order converted.
  */
  const whole = lines.length > 0 && priced === lines.length && missing.size === 0;
  const cost = anyCost ? Math.round(costInBase) : null;
  const sell = anySell ? Math.round(sellInBase) : null;
  const margin = whole && cost != null && sell != null ? sell - cost : null;

  return {
    lines: lines.length,
    costByCurrency,
    sellByCurrency,
    priced,
    costInBase: cost,
    sellInBase: sell,
    marginInBase: margin,
    // Over sell, which is how a margin is quoted; over cost would be markup
    // and the two differ by enough to matter at these numbers.
    marginPct: margin != null && sell != null && sell > 0 ? (margin / sell) * 100 : null,
    unconverted: [...missing].sort(),
  };
}
