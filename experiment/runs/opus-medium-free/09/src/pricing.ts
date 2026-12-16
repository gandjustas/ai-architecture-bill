import { Currency } from './currency';

/**
 * Расчёт стоимости заказа со скидкой. Все суммы в минимальных единицах валюты.
 *
 * Правила:
 *  - сумма позиций (subtotal) больше порога (5000 RUB или эквивалент) — скидка 10%;
 *  - промокод SALE20 — скидка 20%;
 *  - скидки не складываются: применяется большая;
 *  - скидка не больше 50% от subtotal.
 * Скидка округляется вниз до минимальной единицы валюты (копейки/цента).
 */

/**
 * Порог скидки за объём: строго больше 5000 RUB. Для USD/EUR — фиксированный эквивалент
 * по тому же соотношению, что и минимальная сумма оплаты (100 RUB = 2 USD/EUR), т. е. 100 USD/EUR.
 */
export const VOLUME_DISCOUNT_THRESHOLD: Record<Currency, number> = { RUB: 5000_00, USD: 100_00, EUR: 100_00 };
export const VOLUME_DISCOUNT_PERCENT = 10;

export const PROMO_CODES: Readonly<Record<string, number>> = { SALE20: 20 };

export const MAX_DISCOUNT_PERCENT = 50;

export type DiscountType = 'volume' | 'promo';

export interface OrderPricing {
  subtotalKopecks: number;
  discountKopecks: number;
  totalKopecks: number;
  discount: { type: DiscountType; percent: number; promoCode: string | null } | null;
}

export class InvalidPromoCodeError extends Error {
  constructor(public readonly promoCode: string) {
    super(`Unknown promo code: ${promoCode}`);
  }
}

/** Нормализует промокод (регистр и пробелы не важны). Пустая строка — нет промокода. */
export function normalizePromoCode(code: string | null | undefined): string | null {
  const normalized = code?.trim().toUpperCase();
  return normalized ? normalized : null;
}

export function calculateOrderPricing(
  subtotalKopecks: number,
  currency: Currency,
  promoCodeInput?: string | null,
): OrderPricing {
  if (!Number.isSafeInteger(subtotalKopecks) || subtotalKopecks < 0) {
    throw new Error(`Invalid subtotal: ${subtotalKopecks}`);
  }
  const promoCode = normalizePromoCode(promoCodeInput);
  if (promoCode !== null && !(promoCode in PROMO_CODES)) throw new InvalidPromoCodeError(promoCode);

  const candidates: Array<{ type: DiscountType; percent: number; promoCode: string | null }> = [];
  if (subtotalKopecks > VOLUME_DISCOUNT_THRESHOLD[currency]) {
    candidates.push({ type: 'volume', percent: VOLUME_DISCOUNT_PERCENT, promoCode: null });
  }
  if (promoCode !== null) {
    candidates.push({ type: 'promo', percent: PROMO_CODES[promoCode], promoCode });
  }

  // Не складываются: берём наибольшую. При равенстве — первую (за объём).
  const best = candidates.reduce<(typeof candidates)[number] | null>(
    (acc, c) => (acc === null || c.percent > acc.percent ? c : acc),
    null,
  );
  if (!best) {
    return { subtotalKopecks, discountKopecks: 0, totalKopecks: subtotalKopecks, discount: null };
  }

  const percent = Math.min(best.percent, MAX_DISCOUNT_PERCENT);
  const raw = Math.floor((subtotalKopecks * percent) / 100);
  const cap = Math.floor((subtotalKopecks * MAX_DISCOUNT_PERCENT) / 100);
  const discountKopecks = Math.min(raw, cap);
  return {
    subtotalKopecks,
    discountKopecks,
    totalKopecks: subtotalKopecks - discountKopecks,
    discount: { ...best, percent },
  };
}
