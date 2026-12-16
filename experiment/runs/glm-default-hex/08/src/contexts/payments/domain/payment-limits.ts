import { Currency, MinorUnits, assertMinorUnits, formatMoney } from '../../../shared/domain/money';
import { OverpaymentError, PaymentBelowMinimumError } from './errors';

/**
 * Business rules for payment amounts.
 *
 * Minimum: an order cannot be paid if its total (after discount) is below the
 * minimum for the order's currency. The rule concerns the ORDER TOTAL, so it
 * is enforced by the payment use cases (both methods) before any provider
 * interaction — individual parts of a larger order may be below the minimum.
 */
export const MIN_PAYMENT_MINOR: Readonly<Record<Currency, MinorUnits>> = {
  RUB: 10_000, // 100 RUB
  USD: 200, // 2 USD
  EUR: 200, // 2 EUR
};

export function ensurePayableAmount(orderTotalMinor: MinorUnits, currency: Currency): void {
  assertMinorUnits(orderTotalMinor, 'orderTotalMinor');
  const minimum = MIN_PAYMENT_MINOR[currency];
  if (orderTotalMinor < minimum) {
    throw new PaymentBelowMinimumError(
      `Order total ${formatMoney(orderTotalMinor, currency)} is below the minimum of ${formatMoney(minimum, currency)}`,
      { orderTotalMinor, currency, minimumMinor: minimum },
    );
  }
}

/**
 * A payment part must be positive and must not exceed the remaining amount
 * (order total minus the sum of successful payments) — overpayment is
 * forbidden.
 */
export function ensureWithinRemaining(
  amountMinor: MinorUnits,
  remainingMinor: MinorUnits,
  currency: Currency,
): void {
  assertMinorUnits(amountMinor, 'amountMinor');
  if (amountMinor <= 0) {
    throw new OverpaymentError('Payment amount must be a positive integer', { amountMinor });
  }
  if (amountMinor > remainingMinor) {
    throw new OverpaymentError(
      `Payment amount ${formatMoney(amountMinor, currency)} exceeds the remaining ${formatMoney(remainingMinor, currency)}`,
      { amountMinor, remainingMinor, currency },
    );
  }
}
