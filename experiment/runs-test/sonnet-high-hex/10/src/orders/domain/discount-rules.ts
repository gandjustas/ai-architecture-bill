import { validationError } from '../../shared/kernel/errors';
import { Currency } from '../../shared/kernel/money';

/** Discount for a large order: applies when the subtotal is strictly above the threshold of its currency. */
export const LARGE_ORDER_DISCOUNT_PERCENT = 10;

/** 5000 roubles, or the equivalent: 100 USD, 100 EUR (minor units). */
export const LARGE_ORDER_THRESHOLD: Readonly<Record<Currency, number>> = {
  RUB: 500_000,
  USD: 10_000,
  EUR: 10_000,
};

/** Promo codes the customer may enter at checkout, with their discount in percent. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

/** A discount never exceeds this share of the subtotal. */
export const MAX_DISCOUNT_PERCENT = 50;

export interface Discount {
  /** The percentage actually applied (after the cap); 0 when there is no discount. */
  readonly percent: number;
  /** Amount subtracted from the subtotal, in minor units. */
  readonly kopecks: number;
}

/**
 * Reads the promo code from checkout input: absent or blank means none; the code is
 * case-insensitive; an unknown code is refused rather than silently ignored.
 */
export function parsePromoCode(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw validationError('invalid_promo_code', 'promoCode must be a string');
  }
  const code = raw.trim().toUpperCase();
  if (code === '') {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(PROMO_CODES, code)) {
    throw validationError('invalid_promo_code', `Unknown promo code "${raw.trim()}"`);
  }
  return code;
}

/** floor(amount * percent / 100) without leaving the safe integer range. */
export function percentOf(amount: number, percent: number): number {
  const whole = Math.floor(amount / 100);
  const rest = amount - whole * 100;
  return whole * percent + Math.floor((rest * percent) / 100);
}

/**
 * Discounts do not add up: the larger of "large order" (10%) and the promo code's (20% for
 * SALE20) applies, and never more than 50% of the subtotal.
 */
export function calculateDiscount(subtotal: number, currency: Currency, promoCode: string | null): Discount {
  const largeOrder = subtotal > LARGE_ORDER_THRESHOLD[currency] ? LARGE_ORDER_DISCOUNT_PERCENT : 0;
  const promo = promoCode === null ? 0 : (PROMO_CODES[promoCode] ?? 0);
  const percent = Math.min(Math.max(largeOrder, promo), MAX_DISCOUNT_PERCENT);
  return { percent, kopecks: percentOf(subtotal, percent) };
}
