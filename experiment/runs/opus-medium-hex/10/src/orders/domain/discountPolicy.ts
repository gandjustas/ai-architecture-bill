import { Currency } from '../../shared/domain/currency';
import { ValidationError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

/**
 * Политика скидок на заказ (чистая доменная логика, без зависимостей).
 *
 * - Сумма заказа больше порога → скидка 10%. Порог: 5000 ₽; для USD/EUR — 100 $ / 100 €
 *   (тот же масштаб, что и у минимальной суммы оплаты 100 ₽ ≈ 2 $ ≈ 2 €; курсов в домене нет).
 * - Промокод SALE20 → скидка 20%.
 * - Скидки не складываются: применяется большая.
 * - Скидка не может превышать 50% суммы.
 *
 * Скидка считается один раз при оформлении и фиксируется в заказе: последующие изменения
 * правил не меняют сумму уже оформленных заказов.
 */

export type DiscountKind = 'VOLUME' | 'PROMO_CODE';

export interface Discount {
  readonly kind: DiscountKind;
  /** Процент скидки (целое число). */
  readonly percent: number;
  /** Сумма скидки в валюте заказа. */
  readonly amount: Money;
  /** Применённый промокод (только для kind = PROMO_CODE). */
  readonly promoCode: string | null;
}

export const VOLUME_DISCOUNT_PERCENT = 10;
/** «Больше» — строго: ровно 5000 ₽ скидку не даёт. */
export const VOLUME_DISCOUNT_THRESHOLD: Readonly<Record<Currency, Money>> = {
  RUB: Money.of(5_000_00, 'RUB'),
  USD: Money.of(100_00, 'USD'),
  EUR: Money.of(100_00, 'EUR'),
};

export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export const MAX_DISCOUNT_PERCENT = 50;

/** Пустая строка/пробелы — промокода нет; регистр и пробелы по краям не важны. */
export function normalizePromoCode(code: string | null | undefined): string | null {
  const normalized = (code ?? '').trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

/**
 * Неизвестный промокод — ошибка оформления: покупатель ввёл его, рассчитывая на скидку,
 * и должен узнать, что она не применится.
 */
export function assertKnownPromoCode(code: string | null): void {
  if (code !== null && !(code in PROMO_CODES)) {
    throw new ValidationError(`Промокод ${code} не найден`, 'PROMO_CODE_INVALID');
  }
}

/** Скидка на сумму subtotal (позиции × цены); null — скидки нет. */
export function calculateDiscount(subtotal: Money, rawPromoCode: string | null | undefined): Discount | null {
  const promoCode = normalizePromoCode(rawPromoCode);
  assertKnownPromoCode(promoCode);

  const candidates: { kind: DiscountKind; percent: number; promoCode: string | null }[] = [];
  if (VOLUME_DISCOUNT_THRESHOLD[subtotal.currency].isLessThan(subtotal)) {
    candidates.push({ kind: 'VOLUME', percent: VOLUME_DISCOUNT_PERCENT, promoCode: null });
  }
  if (promoCode !== null) {
    candidates.push({ kind: 'PROMO_CODE', percent: PROMO_CODES[promoCode], promoCode });
  }
  if (candidates.length === 0) return null;

  // Не складываются — берём большую; при равенстве предпочитаем промокод (покупатель его ввёл).
  const best = candidates.reduce((a, b) => (b.percent >= a.percent ? b : a));
  const percent = Math.min(best.percent, MAX_DISCOUNT_PERCENT);

  // Округление до минимальной единицы валюты — в пользу покупателя (вверх), но не больше 50% суммы.
  const raw = Math.ceil((subtotal.amountMinor * percent) / 100);
  const cap = Math.floor((subtotal.amountMinor * MAX_DISCOUNT_PERCENT) / 100);
  const amountMinor = Math.min(raw, cap);
  if (amountMinor <= 0) return null;

  return { kind: best.kind, percent, amount: Money.of(amountMinor, subtotal.currency), promoCode: best.promoCode };
}
