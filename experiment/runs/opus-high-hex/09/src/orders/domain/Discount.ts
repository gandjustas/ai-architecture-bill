import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import type { PromoCode } from './PromoCode';

/**
 * Скидка на заказ. Правила:
 *  - сумма заказа больше 5000 ₽ (или эквивалента: 100 $, 100 €) — скидка 10%;
 *  - в заказе указан промокод SALE20 — скидка 20%;
 *  - скидки не складываются: применяется большая;
 *  - скидка не может превышать 50% суммы заказа.
 * Порог считается от суммы позиций до скидки. Эквиваленты заданы отдельно для каждой валюты,
 * без пересчёта по курсу, в той же пропорции, что и минимальная сумма оплаты (100 ₽ = 2 $ = 2 €).
 * Сумма скидки округляется до минимальной единицы валюты («половина — вверх»).
 */
export type DiscountKind = 'large_order' | 'promo_code';

export const DISCOUNT_KINDS: readonly DiscountKind[] = ['large_order', 'promo_code'];

export function isDiscountKind(value: string): value is DiscountKind {
  return (DISCOUNT_KINDS as readonly string[]).includes(value);
}

/** Сумма заказа, превышение которой даёт скидку за крупный заказ (в минимальных единицах валюты). */
const LARGE_ORDER_THRESHOLD_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 5000_00,
  USD: 100_00,
  EUR: 100_00,
};

export const LARGE_ORDER_DISCOUNT_PERCENT = 10;
export const MAX_DISCOUNT_PERCENT = 50;

export function largeOrderThresholdFor(currency: Currency): Money {
  return Money.of(LARGE_ORDER_THRESHOLD_MINOR[currency], currency);
}

export interface AppliedDiscount {
  readonly kind: DiscountKind;
  /** Применённый процент (после ограничения в 50%). */
  readonly percent: number;
  readonly amount: Money;
}

/** Предельная скидка: половина суммы заказа (с округлением вниз — в пользу ограничения). */
export function maxDiscountFor(subtotal: Money): Money {
  return Money.of(Math.floor((subtotal.amountMinor * MAX_DISCOUNT_PERCENT) / 100), subtotal.currency);
}

/**
 * Выбирает скидку для заказа: из подходящих — большую, не больше 50% суммы.
 * null — скидки нет.
 */
export function chooseDiscount(subtotal: Money, promoCode: PromoCode | null): AppliedDiscount | null {
  const candidates: { kind: DiscountKind; percent: number }[] = [];
  if (subtotal.isGreaterThan(largeOrderThresholdFor(subtotal.currency))) {
    candidates.push({ kind: 'large_order', percent: LARGE_ORDER_DISCOUNT_PERCENT });
  }
  if (promoCode) candidates.push({ kind: 'promo_code', percent: promoCode.percent });
  if (candidates.length === 0) return null;

  // Не складываем: берём большую; при равенстве — промокод (покупатель явно его ввёл).
  const best = candidates.reduce((a, b) => (b.percent >= a.percent ? b : a));
  const percent = Math.min(best.percent, MAX_DISCOUNT_PERCENT);
  const maxAmount = maxDiscountFor(subtotal);
  const amount = subtotal.percent(percent);
  return { kind: best.kind, percent, amount: amount.isGreaterThan(maxAmount) ? maxAmount : amount };
}
