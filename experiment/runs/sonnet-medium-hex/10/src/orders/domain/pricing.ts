import { Currency } from '../../shared/domain/currency';
import { ValidationError } from '../../shared/domain/errors';

/** Порог «большого заказа» в минорных единицах: 5000 RUB; для USD/EUR - эквивалент 100 (курс 50:1, как в правиле минимальной суммы). */
export const BIG_ORDER_THRESHOLD_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 5000_00,
  USD: 100_00,
  EUR: 100_00,
};
export const BIG_ORDER_DISCOUNT_PERCENT = 10;

export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

export function normalizePromoCode(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  return c ? c : null;
}

/**
 * Скидка в минорных единицах (округление вниз).
 * - сумма > порога: 10%;
 * - промокод SALE20: 20%;
 * - скидки не складываются - берётся большая;
 * - скидка не больше 50% суммы.
 */
export function calculateDiscount(subtotalMinor: number, currency: Currency, promoCode: string | null): number {
  let percent = 0;
  if (subtotalMinor > BIG_ORDER_THRESHOLD_MINOR[currency]) percent = BIG_ORDER_DISCOUNT_PERCENT;
  if (promoCode !== null) {
    const promoPercent = PROMO_CODES[promoCode];
    if (promoPercent === undefined) throw new ValidationError(`Неизвестный промокод: ${promoCode}`);
    percent = Math.max(percent, promoPercent);
  }
  percent = Math.min(percent, MAX_DISCOUNT_PERCENT);
  return Math.floor((subtotalMinor * percent) / 100);
}
