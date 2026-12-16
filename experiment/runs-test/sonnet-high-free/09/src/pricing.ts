import type { Currency } from './currency.js';
import { badRequest } from './errors.js';

/** Known promo codes and their discount in percent. */
const PROMO_CODES: Readonly<Record<string, number>> = { SALE20: 20 };

/** A discount never exceeds this share of the order subtotal. */
export const MAX_DISCOUNT_PERCENT = 50;

/** Volume discount: 10% when the subtotal is strictly greater than the threshold. */
export const VOLUME_DISCOUNT_PERCENT = 10;
/**
 * "5000 rubles" in each currency, in minor units. The task only names rubles; for USD and EUR the
 * same exchange rate as in the minimum payable amount rule (100 RUB = 2 USD/EUR) is assumed.
 */
export const VOLUME_DISCOUNT_THRESHOLD_MINOR: Record<Currency, number> = {
  RUB: 500_000,
  USD: 10_000,
  EUR: 10_000,
};

export type DiscountType = 'volume' | 'promo';

export interface Pricing {
  subtotalKopecks: number;
  discountKopecks: number;
  discountPercent: number;
  discountType: DiscountType | null;
  /** The promo code the customer entered (normalized), if any - even when the volume discount won. */
  promoCode: string | null;
  /** Amount to pay: subtotal minus discount. */
  totalKopecks: number;
}

/** Normalizes the promo code from a request; throws 400 for a wrong type or an unknown code. */
export function parsePromoCode(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw badRequest('Field "promoCode" must be a string');
  const code = raw.trim().toUpperCase();
  if (code === '') return null;
  if (!Object.hasOwn(PROMO_CODES, code)) throw badRequest('Unknown promo code', { promoCode: raw });
  return code;
}

/**
 * Discounts do not stack: the larger of the volume discount and the promo discount applies,
 * capped at 50% of the subtotal. The discount is rounded down to a whole minor unit.
 */
export function calculatePricing(
  subtotalKopecks: number,
  currency: Currency,
  promoCode: string | null,
): Pricing {
  const volume =
    subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD_MINOR[currency] ? VOLUME_DISCOUNT_PERCENT : 0;
  const promo = promoCode ? (PROMO_CODES[promoCode] ?? 0) : 0;

  let percent = Math.max(volume, promo);
  const discountType: DiscountType | null = percent === 0 ? null : promo >= volume ? 'promo' : 'volume';
  percent = Math.min(percent, MAX_DISCOUNT_PERCENT);

  const discountKopecks = Math.floor((subtotalKopecks * percent) / 100);
  return {
    subtotalKopecks,
    discountKopecks,
    discountPercent: percent,
    discountType,
    promoCode,
    totalKopecks: subtotalKopecks - discountKopecks,
  };
}
