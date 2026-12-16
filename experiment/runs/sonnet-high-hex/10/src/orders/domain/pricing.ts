import { ValidationError } from '../../shared/kernel/errors';
import { Currency } from '../../shared/kernel/money';

/**
 * Расчёт стоимости заказа со скидкой (чистая функция, без зависимостей).
 *
 * Правила:
 *  1. Если сумма заказа (до скидки) БОЛЬШЕ порога - скидка 10%.
 *     Порог: 5000 RUB; для USD и EUR - эквивалент 100 (по тому же курсу, что и минимальная сумма оплаты: 100 RUB = 2 USD/EUR).
 *  2. Промокод SALE20 даёт скидку 20%.
 *  3. Скидки не складываются: применяется большая.
 *  4. Скидка не может превышать 50% суммы.
 * Скидка округляется вниз до минимальной единицы валюты (копейки, центы).
 */

export const VOLUME_DISCOUNT_PERCENT = 10;
export const MAX_DISCOUNT_PERCENT = 50;

/** Заказ с суммой строго больше порога получает скидку за объём (в минимальных единицах валюты). */
export const VOLUME_DISCOUNT_THRESHOLD: Readonly<Record<Currency, number>> = {
  RUB: 5000_00,
  USD: 100_00,
  EUR: 100_00,
};

/** Действующие промокоды: код -> процент скидки. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export type DiscountRule = 'VOLUME' | 'PROMO_CODE';

export class InvalidPromoCodeError extends ValidationError {
  constructor(code: string) {
    super(`promo code "${code}" is not valid`);
  }
}

export interface PriceBreakdown {
  /** Сумма позиций до скидки. */
  subtotalKopecks: number;
  discountPercent: number;
  discountKopecks: number;
  /** Нормализованный промокод, если он был указан и действителен. */
  promoCode: string | null;
  /** Какая скидка применена; null - скидки нет. */
  discountRule: DiscountRule | null;
  /** Итог к оплате: сумма после скидки. */
  totalKopecks: number;
}

/** Приводит ввод покупателя к виду кода: без пробелов по краям, в верхнем регистре. Пустой ввод - «промокода нет». */
export function normalizePromoCode(input: string | null | undefined): string | null {
  const code = input?.trim().toUpperCase();
  return code ? code : null;
}

export function calculatePrice(input: {
  subtotalKopecks: number;
  currency: Currency;
  promoCode?: string | null;
}): PriceBreakdown {
  const { subtotalKopecks, currency } = input;
  const promoCode = normalizePromoCode(input.promoCode);

  let promoPercent = 0;
  if (promoCode !== null) {
    const percent = PROMO_CODES[promoCode];
    if (percent === undefined) throw new InvalidPromoCodeError(promoCode);
    promoPercent = percent;
  }
  const volumePercent = subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD[currency] ? VOLUME_DISCOUNT_PERCENT : 0;

  // Скидки не складываются - берём большую; при равенстве считаем применённым промокод
  const rule: DiscountRule | null =
    promoPercent === 0 && volumePercent === 0 ? null : promoPercent >= volumePercent ? 'PROMO_CODE' : 'VOLUME';
  const discountPercent = Math.min(Math.max(promoPercent, volumePercent), MAX_DISCOUNT_PERCENT);

  const scaled = subtotalKopecks * discountPercent;
  const discountKopecks = (scaled - (scaled % 100)) / 100; // целочисленно, округление вниз

  return {
    subtotalKopecks,
    discountPercent,
    discountKopecks,
    promoCode,
    discountRule: rule,
    totalKopecks: subtotalKopecks - discountKopecks,
  };
}
