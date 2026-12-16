import { Currency } from './currency';

/*
 * Order pricing: total = subtotal (Σ price × quantity) − discount.
 *
 * Discount rules:
 *  - "volume": subtotal greater than VOLUME_DISCOUNT_THRESHOLD → 10%;
 *  - "promo":  promo code SALE20 entered at checkout → 20%;
 *  - discounts do not stack: the larger one is applied;
 *  - the discount never exceeds MAX_DISCOUNT_PERCENT (50%) of the subtotal.
 * Amounts are integers in minor units; the discount is rounded down to a whole kopeck/cent.
 */

/** "Больше 5000 рублей"; for USD/EUR the same 50:1 equivalent as the payment minimum (100 RUB = 2 USD/EUR). */
export const VOLUME_DISCOUNT_THRESHOLD: Record<Currency, number> = {
  RUB: 5000_00,
  USD: 100_00,
  EUR: 100_00,
};
export const VOLUME_DISCOUNT_PERCENT = 10;

export const PROMO_CODES: Record<string, number> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

export type DiscountType = 'volume' | 'promo';

export interface Pricing {
  subtotalKopecks: number;
  discountKopecks: number;
  totalKopecks: number;
  /** Applied discount, or null when there is none. */
  discount: { type: DiscountType; percent: number; promoCode: string | null } | null;
}

export class InvalidPromoCodeError extends Error {
  constructor(public readonly code: string) {
    super(`Unknown promo code: ${code}`);
  }
}

/** Normalizes a promo code as typed by the buyer (case and surrounding spaces don't matter). */
export function normalizePromoCode(code: string): string {
  return code.trim().toUpperCase();
}

export function priceOrder(subtotalKopecks: number, currency: Currency, promoCode?: string | null): Pricing {
  const candidates: Array<{ type: DiscountType; percent: number; promoCode: string | null }> = [];

  if (subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD[currency]) {
    candidates.push({ type: 'volume', percent: VOLUME_DISCOUNT_PERCENT, promoCode: null });
  }
  if (promoCode !== undefined && promoCode !== null) {
    const code = normalizePromoCode(promoCode);
    const percent = PROMO_CODES[code];
    if (percent === undefined) throw new InvalidPromoCodeError(code);
    candidates.push({ type: 'promo', percent, promoCode: code });
  }

  // Not cumulative: take the largest; on a tie prefer the one that needs no code.
  const best = candidates.reduce<(typeof candidates)[number] | null>(
    (acc, c) => (acc === null || c.percent > acc.percent ? c : acc),
    null,
  );
  if (!best) return { subtotalKopecks, discountKopecks: 0, totalKopecks: subtotalKopecks, discount: null };

  const percent = Math.min(best.percent, MAX_DISCOUNT_PERCENT);
  const cap = Math.floor((subtotalKopecks * MAX_DISCOUNT_PERCENT) / 100);
  const discountKopecks = Math.min(Math.floor((subtotalKopecks * percent) / 100), cap);
  return {
    subtotalKopecks,
    discountKopecks,
    totalKopecks: subtotalKopecks - discountKopecks,
    discount: discountKopecks > 0 ? { ...best, percent } : null,
  };
}
