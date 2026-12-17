import { Currency } from './currency';

/**
 * Order discount rules.
 *
 * - Bulk discount: 10% when the order total exceeds 5000 RUB
 *   (the rule is defined for RUB orders);
 * - Promo discount: 20% when the promo code SALE20 is applied;
 * - Discounts are not stacked — the larger one applies;
 * - The discount can never exceed 50% of the order total.
 *
 * All amounts are integer cents.
 */

export const PROMOCODE_SALE20 = 'SALE20';

export const BULK_DISCOUNT_PERCENT = 10;
export const PROMO_DISCOUNT_PERCENT = 20;
export const MAX_DISCOUNT_PERCENT = 50;

/**
 * Bulk-discount threshold in cents, per currency.
 * Currently defined for RUB: total must exceed 5000 RUB (500000 cents).
 */
export const BULK_DISCOUNT_THRESHOLD_CENTS: Partial<Record<Currency, number>> = {
  RUB: 500000,
};

export type DiscountSource = 'bulk' | 'promo' | null;

export interface DiscountResult {
  baseTotalCents: number;
  discountCents: number;
  totalCents: number;
  discountSource: DiscountSource;
}

export function calculateDiscount(
  baseTotalCents: number,
  currency: Currency,
  promoCode?: string | null,
): DiscountResult {
  let discountCents = 0;
  let discountSource: DiscountSource = null;

  // Bulk discount: 10% above the threshold (RUB orders only for now).
  const threshold = BULK_DISCOUNT_THRESHOLD_CENTS[currency];
  if (threshold !== undefined && baseTotalCents > threshold) {
    discountCents = Math.floor(
      (baseTotalCents * BULK_DISCOUNT_PERCENT) / 100,
    );
    discountSource = 'bulk';
  }

  // Promo discount: 20% with SALE20; discounts are not stacked,
  // so it replaces the bulk discount only if it is larger.
  if (promoCode && promoCode.toUpperCase() === PROMOCODE_SALE20) {
    const promoDiscountCents = Math.floor(
      (baseTotalCents * PROMO_DISCOUNT_PERCENT) / 100,
    );
    if (promoDiscountCents > discountCents) {
      discountCents = promoDiscountCents;
      discountSource = 'promo';
    }
  }

  // The discount can never exceed 50% of the total.
  const maxDiscountCents = Math.floor(
    (baseTotalCents * MAX_DISCOUNT_PERCENT) / 100,
  );
  if (discountCents > maxDiscountCents) {
    discountCents = maxDiscountCents;
  }

  return {
    baseTotalCents,
    discountCents,
    totalCents: baseTotalCents - discountCents,
    discountSource,
  };
}