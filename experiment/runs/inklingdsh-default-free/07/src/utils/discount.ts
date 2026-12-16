import { Currency } from '../types';
import { badRequest } from '../errors';

/**
 * Buyer discount rules.
 *
 * - Subtotal above the threshold of the order's currency -> 10% discount
 *   (5000.00 RUB; equivalently 100.00 USD / 100.00 EUR, keeping the same
 *   50 RUB = 1 USD/EUR ratio used for the minimum-payment equivalents).
 * - Promo code SALE20 entered at checkout -> 20% discount.
 * - Discounts do not stack — the larger applies. Never more than 50%.
 */
export const DISCOUNT_THRESHOLDS: Record<Currency, number> = {
  RUB: 500_000, // 5000.00 RUB in kopecks
  USD: 10_000,  // 100.00 USD in cents
  EUR: 10_000,  // 100.00 EUR in cents
};

export const THRESHOLD_DISCOUNT_PERCENT = 10;
export const PROMO_DISCOUNTS: Record<string, number> = {
  SALE20: 20,
};
export const MAX_DISCOUNT_PERCENT = 50;

export interface DiscountResult {
  subtotal_kopecks: number;
  discount_percent: number;
  discount_kopecks: number;
  /** promo code that was validated and applied, if any */
  promo_code: string | null;
  total_kopecks: number;
}

/**
 * Validates and normalizes a promo code. Throws a 400 for malformed or
 * unknown codes. Returns the normalized code, or null when absent.
 */
export function normalizePromoCode(promoCode: unknown): string | null {
  if (promoCode === undefined || promoCode === null || promoCode === '') return null;
  if (typeof promoCode !== 'string') {
    throw badRequest('promo_code must be a string');
  }
  const normalized = promoCode.trim().toUpperCase();
  if (!normalized) return null;
  if (!(normalized in PROMO_DISCOUNTS)) {
    throw badRequest(`Unknown promo code: ${normalized}`);
  }
  return normalized;
}

/**
 * Computes the discount and the final total for an order.
 * Throws a 400 for unknown promo codes.
 */
export function computeOrderTotal(
  subtotalKopecks: number,
  currency: Currency,
  promoCode?: unknown
): DiscountResult {
  const normalizedPromo = normalizePromoCode(promoCode);

  const promoPercent = normalizedPromo ? PROMO_DISCOUNTS[normalizedPromo] : 0;
  const thresholdPercent =
    subtotalKopecks > DISCOUNT_THRESHOLDS[currency] ? THRESHOLD_DISCOUNT_PERCENT : 0;

  // The larger rule wins; discounts never stack.
  const percent = Math.min(Math.max(promoPercent, thresholdPercent), MAX_DISCOUNT_PERCENT);

  const discountKopecks = Math.floor((subtotalKopecks * percent) / 100);
  const totalKopecks = Math.max(0, subtotalKopecks - discountKopecks);

  return {
    subtotal_kopecks: subtotalKopecks,
    discount_percent: percent,
    discount_kopecks: discountKopecks,
    promo_code: normalizedPromo,
    total_kopecks: totalKopecks,
  };
}
