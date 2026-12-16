import { ValidationError } from '../../shared/domain/errors';
import type { Currency, Kopecks } from '../../shared/domain/money';

/**
 * Скидки заказа (чистая доменная политика).
 *
 * - крупный заказ: сумма позиций больше 5000 ₽ (или эквивалента: 100 $ / 100 € — по тому же соотношению
 *   1 $ = 1 € ≈ 50 ₽, что и в правиле минимальной оплаты 100 ₽ / 2 $ / 2 €) — скидка 10%;
 * - промокод SALE20, введённый при оформлении, — скидка 20%;
 * - скидки не складываются: применяется большая;
 * - скидка не может превышать 50% суммы позиций.
 * Скидка округляется до копейки (цента) по правилам арифметики, потолок 50% — вниз.
 */
export type DiscountKind = 'large_order' | 'promo_code';

export interface Discount {
  readonly kind: DiscountKind;
  /** Процент, давший скидку (до ограничения потолком). */
  readonly percent: number;
  readonly amountKopecks: Kopecks;
  /** Промокод, если скидка по промокоду. */
  readonly promoCode: string | null;
}

export interface DiscountRules {
  /** Порог «крупного заказа» в каждой валюте — сумма позиций должна быть строго больше. */
  readonly largeOrderThresholdKopecks: Readonly<Record<Currency, Kopecks>>;
  readonly largeOrderPercent: number;
  /** Промокод (в верхнем регистре) → процент скидки. */
  readonly promoCodes: Readonly<Record<string, number>>;
  /** Потолок скидки в процентах от суммы позиций. */
  readonly maxPercent: number;
}

export const DISCOUNT_RULES: DiscountRules = {
  largeOrderThresholdKopecks: { RUB: 500_000, USD: 10_000, EUR: 10_000 },
  largeOrderPercent: 10,
  promoCodes: { SALE20: 20 },
  maxPercent: 50,
};

/** Нормализует промокод (регистр и пробелы не важны) и проверяет, что он существует. Пустой — нет промокода. */
export function parsePromoCode(raw: string | undefined | null, rules: DiscountRules = DISCOUNT_RULES): string | null {
  if (raw === undefined || raw === null) return null;
  const code = raw.trim().toUpperCase();
  if (code === '') return null;
  if (!Object.hasOwn(rules.promoCodes, code)) {
    throw new ValidationError('invalid_promo_code', `Promo code "${raw.trim()}" is not valid`, { field: 'promoCode' });
  }
  return code;
}

/** Лучшая доступная скидка или null. */
export function calculateDiscount(
  subtotalKopecks: Kopecks,
  currency: Currency,
  rawPromoCode: string | null,
  rules: DiscountRules = DISCOUNT_RULES,
): Discount | null {
  const promoCode = parsePromoCode(rawPromoCode, rules);
  const candidates: { kind: DiscountKind; percent: number; promoCode: string | null }[] = [];
  if (subtotalKopecks > rules.largeOrderThresholdKopecks[currency]) {
    candidates.push({ kind: 'large_order', percent: rules.largeOrderPercent, promoCode: null });
  }
  if (promoCode !== null) {
    candidates.push({ kind: 'promo_code', percent: rules.promoCodes[promoCode]!, promoCode });
  }
  if (candidates.length === 0) return null;

  // Скидки не складываются — берём большую; при равенстве — по промокоду (покупатель его ввёл).
  const best = candidates.reduce((a, b) => (b.percent >= a.percent ? b : a));
  const cap = Math.floor((subtotalKopecks * rules.maxPercent) / 100);
  const amountKopecks = Math.min(Math.round((subtotalKopecks * best.percent) / 100), cap);
  if (amountKopecks <= 0) return null;
  return { kind: best.kind, percent: best.percent, amountKopecks, promoCode: best.promoCode };
}
