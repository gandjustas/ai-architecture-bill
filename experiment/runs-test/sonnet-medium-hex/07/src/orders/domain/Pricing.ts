import { Currency } from '../../shared/domain/currency';
import { validation } from '../../shared/domain/errors';

/** Order total above this (minor units) earns the volume discount: 5000 RUB, or the 1:50 equivalent in USD/EUR. */
export const VOLUME_THRESHOLD_CENTS: Record<Currency, number> = { RUB: 500_000, USD: 10_000, EUR: 10_000 };
export const VOLUME_DISCOUNT_PERCENT = 10;
export const PROMO_CODES: Record<string, number> = { SALE20: 20 };
export const MAX_DISCOUNT_PERCENT = 50;

export interface Pricing {
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  promoCode: string | null;
}

export function normalizePromoCode(input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input !== 'string') throw validation('promoCode must be a string', 'invalid_promo_code');
  const code = input.trim().toUpperCase();
  if (!(code in PROMO_CODES)) throw validation('unknown promo code', 'invalid_promo_code');
  return code;
}

/**
 * Discounts do not stack: the larger of (volume 10% if subtotal > threshold) and (promo percent) applies,
 * capped at 50% of the subtotal. Amounts are rounded down to whole minor units.
 */
export function priceOrder(subtotalCents: number, currency: Currency, promoInput: unknown): Pricing {
  const promoCode = normalizePromoCode(promoInput);
  const volume = subtotalCents > VOLUME_THRESHOLD_CENTS[currency] ? VOLUME_DISCOUNT_PERCENT : 0;
  const promo = promoCode ? PROMO_CODES[promoCode] : 0;
  const percent = Math.min(Math.max(volume, promo), MAX_DISCOUNT_PERCENT);
  const discountCents = Math.floor((subtotalCents * percent) / 100);
  return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, promoCode };
}
