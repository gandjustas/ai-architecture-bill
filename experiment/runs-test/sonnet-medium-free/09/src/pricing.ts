export const PROMO_CODES: Record<string, number> = { SALE20: 20 };
const BIG_ORDER_THRESHOLD_RUB_KOPECKS = 500000; // строго больше 5000 руб.
const BIG_ORDER_PERCENT = 10;
const MAX_DISCOUNT_PERCENT = 50;

export function normalizePromo(code: unknown): string | null {
  if (code === undefined || code === null || code === '') return null;
  if (typeof code !== 'string') return 'INVALID';
  return code.trim().toUpperCase() || null;
}

/** Скидки не складываются: берётся большая, но не более 50%. Скидка за сумму действует для заказов в рублях. */
export function computeDiscount(subtotal: number, currency: string, promo: string | null): number {
  let pct = 0;
  if (currency === 'RUB' && subtotal > BIG_ORDER_THRESHOLD_RUB_KOPECKS) pct = BIG_ORDER_PERCENT;
  if (promo) pct = Math.max(pct, PROMO_CODES[promo] ?? 0);
  pct = Math.min(pct, MAX_DISCOUNT_PERCENT);
  return Math.floor((subtotal * pct) / 100);
}
