import { Currency } from '../../shared/kernel/money';

/**
 * Бизнес-правило: заказ нельзя оплатить, если его сумма меньше минимальной.
 * Минимум задан в минимальных единицах валюты заказа: 100 рублей, 2 доллара, 2 евро.
 */
export const MIN_PAYABLE_AMOUNT: Readonly<Record<Currency, number>> = {
  RUB: 100_00,
  USD: 2_00,
  EUR: 2_00,
};

export function minimumPayableAmount(currency: Currency): number {
  return MIN_PAYABLE_AMOUNT[currency];
}
