import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';

/**
 * Бизнес-правило: заказ нельзя оплатить, если его сумма меньше минимальной.
 * Минимум задан отдельно для каждой валюты (без пересчёта по курсу): 100 ₽, 2 $ или 2 €.
 * Суммы — в минимальных единицах валюты.
 */
const MINIMUM_PAYMENT_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 100_00,
  USD: 2_00,
  EUR: 2_00,
};

export function minimumPaymentFor(currency: Currency): Money {
  return Money.of(MINIMUM_PAYMENT_MINOR[currency], currency);
}
