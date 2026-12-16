import { Currency, toRubMinor } from '../../lib/currency';
import { HttpError } from '../../lib/errors';

/** Порог объёмной скидки: сумма позиций больше 5000 ₽ (в минорных единицах RUB). */
export const VOLUME_THRESHOLD_RUB_MINOR = 500_000;

export const VOLUME_DISCOUNT_PERCENT = 10;

/** Промокоды, вводимые покупателем при оформлении: код → процент скидки. */
export const PROMO_DISCOUNTS: Record<string, number> = {
  SALE20: 20,
};

/** Предохранитель: скидка не может превышать 50% суммы заказа. */
export const MAX_DISCOUNT_PERCENT = 50;

export type DiscountRule = 'volume10' | 'promo' | null;

export interface DiscountBreakdown {
  /** Сумма позиций до скидки. */
  subtotalMinor: number;
  /** Применённый процент (уже с учётом предохранителя). */
  discountPercent: number;
  /** Сумма скидки в минорных единицах (округление вниз). */
  discountMinor: number;
  /** Итоговая сумма к оплате. */
  totalMinor: number;
  /** Применённый промокод (null, если сработала объёмная скидка или их нет). */
  promoCode: string | null;
  /** Какое правило дало скидку. */
  rule: DiscountRule;
}

/**
 * Расчёт стоимости заказа: из суммы позиций вычитается скидка.
 *  - объёмная 10% — если сумма позиций больше 5000 ₽ в эквиваленте
 *    (100 USD / 100 EUR по фиксированным тестовым курсам);
 *  - промокод SALE20 — 20%;
 *  - скидки не складываются: применяется большая;
 *  - скидка не может превышать 50% суммы (предохранитель).
 * Неизвестный промокод — ошибка, а не молчаливое игнорирование.
 */
export function calculateDiscount(input: {
  subtotalMinor: number;
  currency: Currency;
  promoCode?: string | null;
}): DiscountBreakdown {
  const { subtotalMinor, currency } = input;
  if (!Number.isInteger(subtotalMinor) || subtotalMinor < 0) {
    throw new HttpError(400, 'Некорректная сумма заказа');
  }

  const rawPromo = input.promoCode?.trim().toUpperCase() || null;
  let promoPercent = 0;
  if (rawPromo !== null) {
    const percent = PROMO_DISCOUNTS[rawPromo];
    if (percent === undefined) {
      throw new HttpError(400, `Промокод "${rawPromo}" не найден или недействителен`, {
        promoCode: rawPromo,
      });
    }
    promoPercent = percent;
  }

  const volumePercent =
    toRubMinor(subtotalMinor, currency) > VOLUME_THRESHOLD_RUB_MINOR
      ? VOLUME_DISCOUNT_PERCENT
      : 0;

  // Скидки не складываются: применяется большая из применимых.
  let percent = Math.max(volumePercent, promoPercent);
  let rule: DiscountRule = null;
  let appliedPromo: string | null = null;
  if (promoPercent > volumePercent) {
    rule = 'promo';
    appliedPromo = rawPromo;
  } else if (volumePercent > 0) {
    rule = 'volume10';
  }

  // Предохранитель от слишком щедрых промокодов в будущем.
  percent = Math.min(percent, MAX_DISCOUNT_PERCENT);

  // Округление вниз до минорной единицы: при ровно 50% скидка никогда
  // не превысит половину суммы даже из-за округления.
  const discountMinor = Math.floor((subtotalMinor * percent) / 100);

  return {
    subtotalMinor,
    discountPercent: percent,
    discountMinor,
    totalMinor: subtotalMinor - discountMinor,
    promoCode: appliedPromo,
    rule,
  };
}
