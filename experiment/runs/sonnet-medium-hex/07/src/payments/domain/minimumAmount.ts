import { Currency } from '../../shared/domain/currency';
import { ValidationError } from '../../shared/domain/errors';

/** Минимальная сумма оплаты в минорных единицах: 100 руб., 2 USD, 2 EUR. */
export const MIN_PAYMENT_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 100_00,
  USD: 2_00,
  EUR: 2_00,
};

/** Бизнес-правило: заказ меньше минимальной суммы оплатить нельзя. */
export function assertPayableAmount(amountMinor: number, currency: Currency): void {
  const min = MIN_PAYMENT_MINOR[currency];
  if (amountMinor < min) {
    throw new ValidationError(
      `Заказ нельзя оплатить: сумма меньше минимальной (${(min / 100).toFixed(2)} ${currency})`);
  }
}
