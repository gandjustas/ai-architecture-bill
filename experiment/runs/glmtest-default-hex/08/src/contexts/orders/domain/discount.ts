import { Currency } from '../../../shared/money';

export const MAX_DISCOUNT_PERCENT = 50;
export const VOLUME_DISCOUNT_PERCENT = 10;
/**
 * Volume discount threshold: orders totalling more than 5000 RUB get 10% off.
 * The threshold is defined in rubles, so it applies to RUB orders only.
 */
export const VOLUME_DISCOUNT_THRESHOLD_MINOR_UNITS = 500_000;
export const PROMO_CODE = 'SALE20';
export const PROMO_DISCOUNT_PERCENT = 20;

export type DiscountSource = 'volume' | 'promo';

export interface OrderDiscount {
  /** Applied discount percent, capped at MAX_DISCOUNT_PERCENT. */
  percent: number;
  /** Discount amount in minor units, subtracted from the subtotal. */
  amountMinorUnits: number;
  source: DiscountSource | null;
}

/** The applied discount can never exceed half of the order subtotal. */
export function capDiscountPercent(percent: number): number {
  return Math.min(percent, MAX_DISCOUNT_PERCENT);
}

function normalizePromoCode(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().toUpperCase() : null;
}

/**
 * Resolves the discount for an order being placed.
 * Discounts never stack: when several apply, the largest one is used.
 * The amount is rounded to the nearest minor unit.
 */
export function resolveDiscount(
  subtotalMinorUnits: number,
  currency: Currency,
  promoCode: unknown,
): OrderDiscount {
  const candidates: Array<{ source: DiscountSource; percent: number }> = [];
  if (currency === 'RUB' && subtotalMinorUnits > VOLUME_DISCOUNT_THRESHOLD_MINOR_UNITS) {
    candidates.push({ source: 'volume', percent: VOLUME_DISCOUNT_PERCENT });
  }
  if (normalizePromoCode(promoCode) === PROMO_CODE) {
    candidates.push({ source: 'promo', percent: PROMO_DISCOUNT_PERCENT });
  }
  if (candidates.length === 0) {
    return { percent: 0, amountMinorUnits: 0, source: null };
  }
  const best = candidates.reduce((a, b) => (b.percent > a.percent ? b : a));
  const percent = capDiscountPercent(best.percent);
  const amountMinorUnits = Math.round((subtotalMinorUnits * percent) / 100);
  return { percent, amountMinorUnits, source: best.source };
}
