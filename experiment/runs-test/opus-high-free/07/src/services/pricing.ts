import { HttpError } from '../errors';
import type { Currency } from '../money';

/**
 * Order pricing: subtotal (Σ price × quantity) minus one discount.
 *
 *  - volume discount: 10% when the subtotal is MORE than 5000 RUB (100 USD / 100 EUR —
 *    fixed equivalents per currency, the same 1:50 ratio as the minimum-payment rule);
 *  - promo code SALE20, entered by the customer at checkout: 20%;
 *  - discounts do not stack: the larger one applies;
 *  - a discount never exceeds 50% of the subtotal.
 *
 * Discounts are rounded down to a whole minor unit (kopeck/cent). Everything downstream —
 * the minimum-payment rule, payment and refund — works with the total after discount.
 */

export const VOLUME_DISCOUNT_THRESHOLD_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 5000_00,
  USD: 100_00,
  EUR: 100_00,
};
export const VOLUME_DISCOUNT_PERCENT = 10;

/** Promo codes and their discount in percent. Codes are matched case-insensitively. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

export type DiscountType = 'volume' | 'promo';

export interface AppliedDiscount {
  type: DiscountType;
  percent: number;
  /** The promo code, when the discount came from one. */
  promoCode: string | null;
}

export interface OrderPricing {
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  discount: AppliedDiscount | null;
  /** The promo code the customer entered (normalized), even if a larger discount won. */
  promoCode: string | null;
}

export class InvalidPromoCodeError extends HttpError {
  constructor(code: string) {
    super(422, 'invalid_promo_code', `Unknown promo code "${code}"`);
  }
}

/** Upper-cased, trimmed code; empty input means no code. Throws for unknown codes. */
export function normalizePromoCode(code: string | null | undefined): string | null {
  const normalized = code?.trim().toUpperCase() ?? '';
  if (normalized === '') return null;
  if (!(normalized in PROMO_CODES)) throw new InvalidPromoCodeError(code!.trim());
  return normalized;
}

/** percent% of amount, rounded down, using integer arithmetic only. */
function percentOf(amountMinor: number, percent: number): number {
  return Math.floor(amountMinor / 100) * percent + Math.floor(((amountMinor % 100) * percent) / 100);
}

export function priceOrder(subtotalMinor: number, currency: Currency, promoCode?: string | null): OrderPricing {
  const code = normalizePromoCode(promoCode);

  const candidates: AppliedDiscount[] = [];
  if (subtotalMinor > VOLUME_DISCOUNT_THRESHOLD_MINOR[currency]) {
    candidates.push({ type: 'volume', percent: VOLUME_DISCOUNT_PERCENT, promoCode: null });
  }
  if (code) {
    candidates.push({ type: 'promo', percent: PROMO_CODES[code], promoCode: code });
  }

  // Discounts do not stack: take the largest. On a tie the promo code is reported,
  // since the customer explicitly asked for it.
  let best: AppliedDiscount | null = null;
  for (const c of candidates) {
    if (!best || c.percent > best.percent || (c.percent === best.percent && c.type === 'promo')) best = c;
  }

  const discountMinor = best
    ? Math.min(percentOf(subtotalMinor, best.percent), percentOf(subtotalMinor, MAX_DISCOUNT_PERCENT))
    : 0;
  return {
    subtotalMinor,
    discountMinor,
    totalMinor: subtotalMinor - discountMinor,
    discount: best && discountMinor > 0 ? best : null,
    promoCode: code,
  };
}
