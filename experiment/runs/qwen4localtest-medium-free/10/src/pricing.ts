/**
 * Расчёт скидки при оформлении заказа.
 *
 * Правила:
 * - если сумма заказа больше 5000 (в валюте заказа; для RUB — 500000 копеек),
 *   скидка 10%;
 * - промокод SALE20 даёт скидку 20%;
 * - скидки не складываются, применяется большая;
 * - скидка не может превышать 50% суммы заказа.
 */

export const PROMO_CODES: Record<string, number> = {
  SALE20: 20,
};

/** 5000.00 в копейках/центах — порог для скидки 10% (в валюте заказа) */
export const THRESHOLD_CENTS = 500_000;
export const THRESHOLD_PERCENT = 10;
export const MAX_DISCOUNT_PERCENT = 50;

export interface DiscountInfo {
  base_cents: number;
  percent: number;
  discount_cents: number;
  total_cents: number;
  promo_code: string | null;
}

/** Скидка в копейках для заданного процента, но не более 50% базы. */
export function cappedDiscountCents(baseCents: number, percent: number): number {
  const cappedPercent = Math.min(percent, MAX_DISCOUNT_PERCENT);
  return Math.floor((baseCents * cappedPercent) / 100);
}

/**
 * Итоговая скидка: выбирается наибольший процент из
 * «пороговой» (10% при сумме > 5000) и промокода; суммы не складываются.
 */
export function calculateDiscount(baseCents: number, promoCode?: string | null): DiscountInfo {
  let percent = 0;
  if (baseCents > THRESHOLD_CENTS) {
    percent = THRESHOLD_PERCENT;
  }
  const normalizedPromo = promoCode ? promoCode.trim().toUpperCase() : null;
  if (normalizedPromo && PROMO_CODES[normalizedPromo] !== undefined) {
    // скидки не складываются — применяется большая
    percent = Math.max(percent, PROMO_CODES[normalizedPromo]);
  }
  const discount = cappedDiscountCents(baseCents, percent);
  return {
    base_cents: baseCents,
    percent,
    discount_cents: discount,
    total_cents: baseCents - discount,
    promo_code: normalizedPromo && PROMO_CODES[normalizedPromo] !== undefined ? normalizedPromo : null,
  };
}