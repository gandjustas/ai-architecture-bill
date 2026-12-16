import { validation } from '../../shared/domain/errors';
import { Currency, Kopecks } from '../../shared/domain/money';

export type DiscountType = 'volume' | 'promo_code';

export interface Discount {
  type: DiscountType;
  /** Nominal percentage of the rule that was applied. */
  percent: number;
  amountKopecks: Kopecks;
}

export interface OrderPrice {
  subtotalKopecks: Kopecks;
  discount: Discount | null;
  totalKopecks: Kopecks;
}

/** Volume discount applies when the subtotal is strictly greater than 5000 RUB (or 100 USD / 100 EUR). */
export const VOLUME_DISCOUNT_THRESHOLD: Record<Currency, Kopecks> = { RUB: 5000_00, USD: 100_00, EUR: 100_00 };
export const VOLUME_DISCOUNT_PERCENT = 10;

/** Known promo codes and their discount percentage. */
export const PROMO_CODES: Readonly<Record<string, number>> = { SALE20: 20 };

/** A discount never exceeds half of the subtotal. */
export const MAX_DISCOUNT_SHARE_PERCENT = 50;

/** Normalizes a promo code entered by the customer; empty means "no code". Unknown codes are rejected. */
export function parsePromoCode(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw validation('promoCode must be a string');
  const code = value.trim().toUpperCase();
  if (!code) return null;
  if (!(code in PROMO_CODES)) throw validation(`unknown promo code "${value.trim()}"`);
  return code;
}

/**
 * Pricing rules: discounts do not stack, the larger one wins; the discount is capped
 * at 50% of the subtotal. Amounts are rounded down to whole minor units.
 */
export function priceOrder(subtotalKopecks: Kopecks, currency: Currency, promoCode: string | null): OrderPrice {
  const candidates: { type: DiscountType; percent: number }[] = [];
  if (subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD[currency]) {
    candidates.push({ type: 'volume', percent: VOLUME_DISCOUNT_PERCENT });
  }
  if (promoCode !== null) {
    const percent = PROMO_CODES[promoCode];
    if (percent === undefined) throw validation(`unknown promo code "${promoCode}"`);
    candidates.push({ type: 'promo_code', percent });
  }

  const best = candidates.reduce<{ type: DiscountType; percent: number } | null>(
    (acc, c) => (acc === null || c.percent > acc.percent ? c : acc),
    null,
  );
  if (!best) return { subtotalKopecks, discount: null, totalKopecks: subtotalKopecks };

  const cap = Math.floor((subtotalKopecks * MAX_DISCOUNT_SHARE_PERCENT) / 100);
  const amountKopecks = Math.min(Math.floor((subtotalKopecks * best.percent) / 100), cap);
  if (amountKopecks <= 0) return { subtotalKopecks, discount: null, totalKopecks: subtotalKopecks };
  return {
    subtotalKopecks,
    discount: { type: best.type, percent: best.percent, amountKopecks },
    totalKopecks: subtotalKopecks - amountKopecks,
  };
}
