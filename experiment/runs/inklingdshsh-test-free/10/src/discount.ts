/** Порог объёма в рублях: выше него — скидка 10% */
export const BULK_THRESHOLD_RUB_KOPEKS = 500000;
export const BULK_DISCOUNT_PERCENT = 10;
export const SALE20_DISCOUNT_PERCENT = 20;
export const MAX_DISCOUNT_PERCENT = 50;
export const SALE20_CODE = 'SALE20';

export interface DiscountResult {
  percent: number;
  kopecks: number;
  coupon_code: string | null;
}

/** Нормализует промокод: trim + верхний регистр. Пустая строка -> null */
export function normalizeCouponCode(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase();
  return normalized || null;
}

/** Известные промокоды */
export function isKnownCoupon(code: string): boolean {
  return code === SALE20_CODE;
}

/**
 * Скидка заказа:
 *   - RUB: сумма до скидки > 5000.00 RUB → 10%;
 *   - промокод SALE20 → 20%;
 *   - по правилам скидки не складываются, берётся большая;
 *   - не более 50% суммы.
 */
export function computeDiscount(subtotalKopecks: number, currency: string, couponCode: string | null): DiscountResult {
  let percent = 0;
  if (currency === 'RUB' && subtotalKopecks > BULK_THRESHOLD_RUB_KOPEKS) {
    percent = Math.max(percent, BULK_DISCOUNT_PERCENT);
  }
  if (couponCode === SALE20_CODE) {
    percent = Math.max(percent, SALE20_DISCOUNT_PERCENT);
  }
  percent = Math.min(percent, MAX_DISCOUNT_PERCENT);
  const kopecks = Math.floor((subtotalKopecks * percent) / 100);
  return {
    percent,
    kopecks,
    coupon_code: couponCode && isKnownCoupon(couponCode) ? couponCode : null,
  };
}
