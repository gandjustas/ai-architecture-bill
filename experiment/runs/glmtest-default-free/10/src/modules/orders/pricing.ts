import { badRequest } from '../../errors';
import type { Currency } from '../../types';

/**
 * Pricing rules for order discounts.
 *
 * - volume discount: 10% when the order subtotal exceeds 5000 RUB. The
 *   per-currency thresholds follow the shop's fixed ratio used across the
 *   service (1 USD / 1 EUR = 50 RUB, see the minimum payable amount rule),
 *   so the equivalent threshold is $100 / €100;
 * - promo code SALE20: 20% (the buyer enters it at checkout);
 * - discounts never stack — the larger one applies;
 * - a discount can never exceed 50% of the subtotal.
 *
 * All amounts are integers in minor currency units (kopecks/cents).
 * The discount is rounded down to a whole minor unit.
 */
export const VOLUME_DISCOUNT_PERCENT = 10;
export const MAX_DISCOUNT_PERCENT = 50;

export const VOLUME_DISCOUNT_THRESHOLD: Record<Currency, number> = {
  RUB: 500_000, // 5000 RUB
  USD: 10_000, // $100 — 5000 RUB at the fixed 50 RUB per USD
  EUR: 10_000, // €100 — same fixed ratio
};

export const PROMO_DISCOUNT_PERCENT: Record<string, number> = {
  SALE20: 20,
};

export interface Discount {
  /** Discount amount in minor units (>= 0). */
  amount: number;
  /** Percent actually applied after the cap (0 when there is no discount). */
  percent: number;
  /** The promo code that produced the discount, if a promo won. */
  promoCode: string | null;
}

/** Applies one discount percent to a subtotal, honoring the 50% cap. */
export function discountForPercent(subtotal: number, percent: number): number {
  const capped = Math.min(percent, MAX_DISCOUNT_PERCENT);
  if (capped <= 0) {
    return 0;
  }
  return Math.floor((subtotal * capped) / 100);
}

/**
 * Picks the single largest discount for the order: the volume discount and
 * the promo discount are candidates, they never stack.
 */
export function calculateDiscount(subtotal: number, currency: Currency, promoCode: string | null): Discount {
  let best: Discount = { amount: 0, percent: 0, promoCode: null };

  if (subtotal > VOLUME_DISCOUNT_THRESHOLD[currency]) {
    best = {
      amount: discountForPercent(subtotal, VOLUME_DISCOUNT_PERCENT),
      percent: VOLUME_DISCOUNT_PERCENT,
      promoCode: null,
    };
  }

  if (promoCode !== null) {
    const percent = PROMO_DISCOUNT_PERCENT[promoCode];
    if (percent !== undefined) {
      const amount = discountForPercent(subtotal, percent);
      if (amount > best.amount) {
        best = { amount, percent, promoCode };
      }
    }
  }

  return best;
}

/**
 * Normalizes the promo code entered by the buyer (trims and uppercases) and
 * validates it against the known codes; unknown codes are rejected with 400.
 * An empty/absent code means "no promo".
 */
export function normalizePromoCode(raw: string | undefined | null): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized === '') {
    return null;
  }
  if (!(normalized in PROMO_DISCOUNT_PERCENT)) {
    throw badRequest(`Unknown promo code "${raw.trim()}"`);
  }
  return normalized;
}

/** Formats a minor-unit amount as a decimal string (all currencies use 2 decimals). */
export function formatMinor(amount: number): string {
  return (amount / 100).toFixed(2);
}

/**
 * Distributes the order discount across items so that the discounted line
 * totals add up to exactly the order total. The base share of every item is
 * proportional; the rounding remainder is spread one minor unit at a time
 * over the items that still have room.
 */
export function allocateDiscountedLines(
  items: { id: number; lineTotal: number }[],
  subtotal: number,
  total: number,
): Map<number, number> {
  const discount = subtotal - total;
  const result = new Map<number, number>();
  if (discount <= 0 || subtotal <= 0) {
    for (const item of items) {
      result.set(item.id, item.lineTotal);
    }
    return result;
  }

  let allocatedDiscount = 0;
  for (const item of items) {
    const share = Math.floor((item.lineTotal * discount) / subtotal);
    allocatedDiscount += share;
    result.set(item.id, item.lineTotal - share);
  }

  let remainder = discount - allocatedDiscount;
  for (let index = 0; remainder > 0 && index < items.length * 2; index += 1) {
    const item = items[index % items.length];
    const discounted = result.get(item.id) ?? 0;
    if (discounted > 0) {
      result.set(item.id, discounted - 1);
      remainder -= 1;
    }
  }
  return result;
}

/**
 * Money (in minor units) that corresponds to the first `units` units of an
 * order item with the given discounted line total. Monotone in `units`;
 * for all units of the item it equals the discounted line total.
 */
export function moneyForUnits(discountedLine: number, units: number, quantity: number): number {
  if (units <= 0) {
    return 0;
  }
  const capped = Math.min(units, quantity);
  return Math.floor((discountedLine * capped) / quantity);
}
