import { Currency, isCurrency } from '../shared/currency';
import { ValidationError } from '../shared/errors';

/** Threshold for the 10% large-order discount — strictly greater, only for RUB orders. */
export const LARGE_ORDER_THRESHOLD_RUB_KOPEKS = 500_000; // 5 000 RUB
export const LARGE_ORDER_DISCOUNT_PERCENT = 10;

/** Promo code with its own discount. */
export const PROMO_SALE20_CODE = 'SALE20';
export const PROMO_SALE20_DISCOUNT_PERCENT = 20;

/** Discounts never exceed 50% of the order amount. */
export const MAX_DISCOUNT_PERCENT = 50;

export interface DiscountResult {
  readonly discountKopecks: number;
  readonly ratePercent: number;
}

/**
 * Computes the discount for the order (in minor units, pre-discount subtotal in).
 * Discounts never stack: the largest applicable rate wins.
 * - RUB orders with subtotal over 5 000 RUB → 10%.
 * - Orders with promo code SALE20 → 20% (any currency).
 * - The rate never exceeds the 50% cap.
 */
export function calculateDiscount(
  subtotalKopecks: number,
  currency: Currency,
  promoCode?: string | null,
): DiscountResult {
  if (!isCurrency(currency)) throw new ValidationError(`Unsupported currency: ${currency}`);
  if (!Number.isInteger(subtotalKopecks) || subtotalKopecks < 0) {
    throw new ValidationError('Subtotal must be a non-negative integer');
  }

  let rate = 0;
  if (currency === 'RUB' && subtotalKopecks > LARGE_ORDER_THRESHOLD_RUB_KOPEKS) {
    rate = LARGE_ORDER_DISCOUNT_PERCENT;
  }
  if (promoCode && promoCode.trim().toUpperCase() === PROMO_SALE20_CODE) {
    rate = Math.max(rate, PROMO_SALE20_DISCOUNT_PERCENT);
  }
  rate = Math.min(rate, MAX_DISCOUNT_PERCENT);

  return {
    discountKopecks: Math.floor((subtotalKopecks * rate) / 100),
    ratePercent: rate,
  };
}
