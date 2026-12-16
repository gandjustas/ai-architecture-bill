import { ValidationError } from '../../../shared/errors.js';

/** Orders above this subtotal (in the order's currency) earn a 10% discount. */
export const DISCOUNT_THRESHOLD_MINOR_UNITS = 500_000; // 5 000.00
export const TIER_DISCOUNT_PERCENT = 10;

/** Promo code that buyers enter at checkout — 20% off. */
export const SALE20_PROMO_CODE = 'SALE20';
export const SALE20_DISCOUNT_PERCENT = 20;

/** The discount never exceeds 50% of the subtotal. */
export const MAX_DISCOUNT_PERCENT = 50;

/** Normalize and validate the promo code the buyer entered at checkout.
 *  Throws ValidationError for non-string input and unknown codes. */
export function normalizePromoCode(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'string') {
    throw new ValidationError('promo code must be a string');
  }
  const trimmed = input.trim().toUpperCase();
  if (trimmed.length === 0) return null;
  if (trimmed !== SALE20_PROMO_CODE) {
    throw new ValidationError(`unsupported promo code "${trimmed}"`);
  }
  return trimmed;
}

/**
 * Discount on the order subtotal:
 * - 10% when the subtotal is greater than 5 000.00 (in the order's currency);
 * - 20% when the SALE20 promo code is used;
 * - the larger applies — discounts do not stack;
 * - the discount never exceeds 50% of the subtotal.
 *
 * The amount is rounded down (never more generous than the percentage).
 */
export function computeOrderDiscount(
  subtotalKopecks: number,
  promoCodeInput: unknown,
): { discountKopecks: number; promoCode: string | null } {
  const promoCode = normalizePromoCode(promoCodeInput);
  if (subtotalKopecks <= 0) return { discountKopecks: 0, promoCode };

  const tierDiscount =
    subtotalKopecks > DISCOUNT_THRESHOLD_MINOR_UNITS
      ? Math.floor((subtotalKopecks * TIER_DISCOUNT_PERCENT) / 100)
      : 0;
  const promoDiscount = promoCode
    ? Math.floor((subtotalKopecks * SALE20_DISCOUNT_PERCENT) / 100)
    : 0;

  const raw = Math.max(tierDiscount, promoDiscount);
  const cap = Math.floor((subtotalKopecks * MAX_DISCOUNT_PERCENT) / 100);
  return { discountKopecks: Math.min(raw, cap), promoCode };
}
