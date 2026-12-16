import { HttpError } from '../errors';
import { type Currency, formatMoney } from '../money';

/**
 * Business rule: an order cannot be paid if its total is below the minimum for its
 * currency. The thresholds are fixed per currency (100 RUB, 2 USD, 2 EUR), not converted
 * at an exchange rate, so the rule does not drift with rates.
 */
export const MIN_PAYMENT_MINOR: Readonly<Record<Currency, number>> = {
  RUB: 100_00,
  USD: 2_00,
  EUR: 2_00,
};

export class BelowMinimumPaymentError extends HttpError {
  constructor(totalMinor: number, currency: Currency) {
    const minimumMinor = MIN_PAYMENT_MINOR[currency];
    super(
      422,
      'amount_below_minimum',
      `Orders below ${formatMoney(minimumMinor, currency)} cannot be paid`,
      { totalMinor, minimumMinor, currency },
    );
  }
}

export function meetsMinimumPayment(totalMinor: number, currency: Currency): boolean {
  return totalMinor >= MIN_PAYMENT_MINOR[currency];
}

export function assertMinimumPayment(totalMinor: number, currency: Currency): void {
  if (!meetsMinimumPayment(totalMinor, currency)) {
    throw new BelowMinimumPaymentError(totalMinor, currency);
  }
}
