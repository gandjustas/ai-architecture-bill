import type { Currency } from './currency';
import { HttpError } from './errors';

/**
 * Расчёт стоимости заказа со скидкой. Все суммы — целые числа в минорных единицах валюты.
 *
 * Правила:
 *  - скидка за объём: если сумма заказа БОЛЬШЕ порога (5000 RUB), скидка 10%;
 *  - промокод SALE20 (вводит покупатель при оформлении): скидка 20%;
 *  - скидки не складываются — применяется большая; при равенстве считается, что применён промокод;
 *  - скидка не может превышать 50% суммы заказа;
 *  - скидка округляется вниз до минорной единицы (в пользу магазина), итог = сумма − скидка.
 *
 * Итог (`totalKopecks`) — это сумма к оплате: именно она используется при оплате (карта и PayPal),
 * в возврате и в проверке минимальной суммы оплаты.
 */

/** Допустимые промокоды: код -> процент скидки. */
const PROMO_CODES: ReadonlyMap<string, number> = new Map([['SALE20', 20]]);

export const VOLUME_DISCOUNT_PERCENT = 10;
export const MAX_DISCOUNT_PERCENT = 50;

/**
 * Порог скидки за объём (строго «больше»): 5000 RUB. В условии задан только рублёвый порог;
 * для USD и EUR взят эквивалент по тому же курсу, что и у минимальной суммы оплаты
 * (100 RUB = 2 USD/EUR): 100 USD / 100 EUR.
 */
export const VOLUME_DISCOUNT_THRESHOLD_MINOR: Record<Currency, number> = {
  RUB: 500000,
  USD: 10000,
  EUR: 10000,
};

export type DiscountType = 'volume' | 'promo';

export interface Pricing {
  /** Сумма позиций «цена × количество» до скидки. */
  subtotalKopecks: number;
  discountKopecks: number;
  discountPercent: number;
  discountType: DiscountType | null;
  promoCode: string | null;
  /** Сумма к оплате: subtotal − discount. */
  totalKopecks: number;
}

/**
 * Приводит введённый промокод к каноническому виду (регистр и пробелы по краям не важны).
 * Пустой ввод — промокода нет (null). Неизвестный код — 422, а не молчаливый отказ в скидке,
 * чтобы покупатель не оформил заказ, думая, что скидка применилась.
 */
export function normalizePromoCode(raw: string | undefined | null): string | null {
  const code = raw?.trim().toUpperCase();
  if (!code) return null;
  if (!PROMO_CODES.has(code)) {
    throw new HttpError(422, 'invalid_promo_code', 'Промокод недействителен');
  }
  return code;
}

/**
 * Сумма К ОПЛАТЕ (после скидки заказа), приходящаяся на позиции общей стоимостью `subtotalPart`
 * (до скидки): subtotalPart − floor(subtotalPart × percent / 100), то же округление вниз, что и в
 * calculatePricing. Для всего заказа (subtotalPart = subtotal) даёт ровно `totalKopecks`.
 *
 * Возврат по позициям = netOfSubtotal(R_после) − netOfSubtotal(R_до), где R — накопленная стоимость
 * ВСЕХ возвращённых позиций заказа. Функция не убывает, поэтому возврат никогда не отрицателен, а сумма
 * всех возвратов телескопически равна netOfSubtotal(R) — без накопления ошибок округления и
 * не больше `totalKopecks`.
 */
export function netOfSubtotal(subtotalPart: number, discountPercent: number): number {
  const discount = Number((BigInt(subtotalPart) * BigInt(discountPercent)) / 100n);
  return subtotalPart - discount;
}

export function calculatePricing(subtotalKopecks: number, currency: Currency, promoCode: string | null): Pricing {
  const volumePercent = subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD_MINOR[currency] ? VOLUME_DISCOUNT_PERCENT : 0;
  const promoPercent = promoCode ? (PROMO_CODES.get(promoCode) ?? 0) : 0;

  // Скидки не складываются: берём большую. Итог ограничен потолком 50%.
  const best = Math.max(volumePercent, promoPercent);
  const percent = Math.min(best, MAX_DISCOUNT_PERCENT);

  // BigInt — чтобы произведение не вышло за безопасный диапазон Number на очень больших суммах.
  const discountKopecks = Number((BigInt(subtotalKopecks) * BigInt(percent)) / 100n);

  // Если после округления скидка равна нулю (микро-сумма), считаем, что скидки нет.
  const applied = discountKopecks > 0;
  const discountPercent = applied ? percent : 0;
  const discountType: DiscountType | null = !applied ? null : promoPercent >= volumePercent ? 'promo' : 'volume';

  return {
    subtotalKopecks,
    discountKopecks,
    discountPercent,
    discountType,
    promoCode,
    totalKopecks: subtotalKopecks - discountKopecks,
  };
}
