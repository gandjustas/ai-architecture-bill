import { ValidationError } from '../../../shared/domain/errors';
import { Currency, MinorUnits } from '../../../shared/domain/money';

/**
 * Pricing policy of the shop: discounts applied at checkout.
 * - volume discount: 10% when the order total (before discount) exceeds the
 *   per-currency threshold (equivalents follow the same 1:50 rate as the
 *   minimum-payment rule);
 * - promo codes (entered by the buyer at checkout): SALE20 → 20%;
 * - discounts do not stack: the larger one applies;
 * - a discount can never exceed 50% of the order total.
 */

export const VOLUME_DISCOUNT_PERCENT = 10;

/** Volume threshold per currency in minor units (5000 RUB ≈ 100 USD ≈ 100 EUR). */
export const VOLUME_DISCOUNT_THRESHOLD_MINOR: Readonly<Record<Currency, MinorUnits>> = {
  RUB: 500_000,
  USD: 10_000,
  EUR: 10_000,
};

/** Promo code → discount percent. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

export interface PromoResolution {
  percent: number;
  /** Normalized promo code that was resolved, or null when none was given. */
  code: string | null;
}

/**
 * Validates the promo code entered at checkout. Unknown codes are an explicit
 * error (so the buyer never believes a discount was applied when it was not);
 * an absent/empty code means no promo discount.
 */
export function resolvePromo(promoCode: string | undefined): PromoResolution {
  if (promoCode === undefined || promoCode === null || promoCode.trim().length === 0) {
    return { percent: 0, code: null };
  }
  const code = promoCode.trim().toUpperCase();
  const percent = PROMO_CODES[code];
  if (percent === undefined) {
    throw new ValidationError(`Unknown promo code: ${code}`, { promoCode: code });
  }
  return { percent, code };
}

export function volumeDiscountPercent(totalMinor: MinorUnits, currency: Currency): number {
  return totalMinor > VOLUME_DISCOUNT_THRESHOLD_MINOR[currency] ? VOLUME_DISCOUNT_PERCENT : 0;
}

export interface DiscountCalculation {
  discountMinor: MinorUnits;
  appliedPercent: number;
  promoCode: string | null;
}

/** Pure pricing function used by Order.place to derive the final total. */
export function calculateDiscountMinor(
  grossTotalMinor: MinorUnits,
  currency: Currency,
  promoCode?: string,
): DiscountCalculation {
  const promo = resolvePromo(promoCode);
  const volumePercent = volumeDiscountPercent(grossTotalMinor, currency);
  // Discounts do not stack: the larger one applies.
  const appliedPercent = Math.max(promo.percent, volumePercent);
  let discountMinor = Math.round((grossTotalMinor * appliedPercent) / 100);
  // A discount can never exceed MAX_DISCOUNT_PERCENT of the order total.
  const maxDiscountMinor = Math.floor((grossTotalMinor * MAX_DISCOUNT_PERCENT) / 100);
  if (discountMinor > maxDiscountMinor) {
    discountMinor = maxDiscountMinor;
  }
  if (discountMinor < 0) {
    discountMinor = 0;
  }
  return { discountMinor, appliedPercent, promoCode: promo.code };
}

/**
 * Splits the order discount across items proportionally to their share of
 * the items sum (rounding drift is corrected on the last item, so the
 * shares always sum exactly to the discount). Used to derive net item prices
 * for partial item refunds.
 */
export function allocateDiscountMinor(
  discountMinor: MinorUnits,
  itemSubtotals: readonly MinorUnits[],
): MinorUnits[] {
  const shares = itemSubtotals.map(() => 0);
  const gross = itemSubtotals.reduce((sum, subtotal) => sum + subtotal, 0);
  if (gross <= 0 || discountMinor <= 0) {
    return shares;
  }
  for (let i = 0; i < itemSubtotals.length; i++) {
    shares[i] = Math.round((discountMinor * itemSubtotals[i]) / gross);
  }
  const drift = discountMinor - shares.reduce((sum, share) => sum + share, 0);
  const last = shares.length - 1;
  shares[last] = Math.min(itemSubtotals[last], Math.max(0, shares[last] + drift));
  return shares;
}
