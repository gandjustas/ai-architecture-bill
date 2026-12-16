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

/*
 * Partial refunds. The order discount is spread over the lines in proportion to
 * their subtotals, so every line has a discounted total and the line totals add up
 * exactly to the order total (the remainder kopecks go to the lines with the
 * largest fractional parts; ties go to the earlier line).
 */
export function discountedLineTotals(lineSubtotals: number[], subtotalKopecks: number, totalKopecks: number): number[] {
  if (subtotalKopecks <= 0) return lineSubtotals.map(() => 0);
  // BigInt: subtotal × total may exceed Number.MAX_SAFE_INTEGER.
  const S = BigInt(subtotalKopecks);
  const T = BigInt(totalKopecks);
  const parts = lineSubtotals.map((s, i) => {
    const num = BigInt(s) * T;
    return { i, floor: num / S, rem: num % S };
  });
  const totals = parts.map((p) => p.floor);
  let rest = T - totals.reduce((a, b) => a + b, 0n);
  const byRemainder = [...parts].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.i - b.i));
  for (const { i } of byRemainder) {
    if (rest <= 0n) break;
    totals[i] += 1n;
    rest -= 1n;
  }
  return totals.map(Number);
}

/**
 * Amount to refund when `count` more units of a line are returned, given `returnedBefore`
 * already returned. The refundable part of the line grows as floor(lineTotal × returned / quantity),
 * so returning a line bit by bit refunds exactly its discounted total in the end.
 */
export function lineRefundAmount(lineTotal: number, quantity: number, returnedBefore: number, count: number): number {
  const upTo = (n: number) =>
    n >= quantity ? lineTotal : Number((BigInt(lineTotal) * BigInt(n)) / BigInt(quantity));
  return upTo(returnedBefore + count) - upTo(returnedBefore);
}
