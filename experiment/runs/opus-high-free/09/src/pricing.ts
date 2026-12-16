import { Currency } from './money';

/*
 * Order pricing rules:
 *   subtotal = sum(unit price x quantity);
 *   discount candidates:
 *     - volume: 10% if subtotal is strictly above the threshold (5000 RUB, or the
 *       per-currency equivalent below);
 *     - promo:  20% with promo code SALE20, entered by the buyer at checkout;
 *   discounts do not stack: the largest single candidate applies;
 *   the discount never exceeds 50% of the subtotal;
 *   total = subtotal - discount. Payment, refund and the minimum-payment rule
 *   all use this total.
 * All arithmetic is on integer minor units; the discount is rounded down to a
 * whole minor unit (the buyer never gets more than the stated percentage).
 */

/**
 * Volume discount threshold per currency. Like the minimum payment amount, the
 * equivalents are fixed (5000 RUB ~ 100 USD ~ 100 EUR, the same 50:1 ratio as
 * 100 RUB ~ 2 USD/EUR), not derived from exchange rates.
 */
export const VOLUME_DISCOUNT = {
  percent: 10,
  thresholdMinor: { RUB: 5_000_00, USD: 100_00, EUR: 100_00 } as Record<Currency, number>,
} as const;

/** Known promo codes (normalized: trimmed, upper case) and their discount in percent. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

export type DiscountType = 'volume' | 'promo';

export interface Pricing {
  currency: Currency;
  subtotalMinor: number;
  discountMinor: number;
  /** Which discount was applied; null if none. */
  discountType: DiscountType | null;
  discountPercent: number;
  /** The valid promo code the buyer entered (even if a larger discount won), or null. */
  promoCode: string | null;
  /** Amount payable: subtotal minus discount. */
  totalMinor: number;
}

export function normalizePromoCode(code: string | null | undefined): string | null {
  const normalized = code?.trim().toUpperCase();
  return normalized ? normalized : null;
}

export function isKnownPromoCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROMO_CODES, code);
}

function percentOf(amountMinor: number, percent: number): number {
  // BigInt keeps amount x percent exact even beyond Number.MAX_SAFE_INTEGER.
  return Number((BigInt(amountMinor) * BigInt(percent)) / 100n);
}

/**
 * Computes the price of an order. `promoCode` must be normalized and known
 * (validate with isKnownPromoCode first); an unknown code is a caller error.
 */
export function priceOrder(subtotalMinor: number, currency: Currency, promoCode: string | null): Pricing {
  const candidates: Array<{ type: DiscountType; percent: number }> = [];

  if (subtotalMinor > VOLUME_DISCOUNT.thresholdMinor[currency]) {
    candidates.push({ type: 'volume', percent: VOLUME_DISCOUNT.percent });
  }
  if (promoCode !== null) {
    if (!isKnownPromoCode(promoCode)) throw new Error(`Unknown promo code ${promoCode}`);
    candidates.push({ type: 'promo', percent: PROMO_CODES[promoCode] });
  }

  // Not cumulative: the single largest discount wins.
  const best = candidates.reduce<{ type: DiscountType; percent: number } | null>(
    (acc, c) => (acc === null || c.percent > acc.percent ? c : acc),
    null,
  );

  const percent = best ? Math.min(best.percent, MAX_DISCOUNT_PERCENT) : 0;
  const discountMinor = Math.min(percentOf(subtotalMinor, percent), percentOf(subtotalMinor, MAX_DISCOUNT_PERCENT));

  return {
    currency,
    subtotalMinor,
    discountMinor,
    discountType: discountMinor > 0 && best ? best.type : null,
    discountPercent: discountMinor > 0 ? percent : 0,
    promoCode,
    totalMinor: subtotalMinor - discountMinor,
  };
}
