import { Currency, MINOR_UNITS_PER_MAJOR } from '../../shared/domain/currency';
import { DomainError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';

/**
 * Бизнес-правило: заказ на сумму меньше минимальной оплатить нельзя.
 * Пороги заданы отдельно для каждой валюты (а не пересчётом по курсу):
 * 100 ₽, 2 $ или 2 €.
 */
export const MINIMUM_PAYMENT: Readonly<Record<Currency, Money>> = {
  RUB: Money.of(100_00, 'RUB'),
  USD: Money.of(2_00, 'USD'),
  EUR: Money.of(2_00, 'EUR'),
};

export function minimumPaymentFor(currency: Currency): Money {
  return MINIMUM_PAYMENT[currency];
}

export class PaymentBelowMinimumError extends DomainError {
  constructor(
    public readonly amount: Money,
    public readonly minimum: Money,
  ) {
    super(
      'UNPROCESSABLE',
      `Сумма заказа меньше минимальной для оплаты (${minimum.amountMinor / MINOR_UNITS_PER_MAJOR[minimum.currency]} ${minimum.currency})`,
      'PAYMENT_BELOW_MINIMUM',
    );
  }
}

/** Бросает PaymentBelowMinimumError, если сумму нельзя оплатить. */
export function assertPayableAmount(amount: Money): void {
  const minimum = minimumPaymentFor(amount.currency);
  if (amount.isLessThan(minimum)) {
    throw new PaymentBelowMinimumError(amount, minimum);
  }
}
