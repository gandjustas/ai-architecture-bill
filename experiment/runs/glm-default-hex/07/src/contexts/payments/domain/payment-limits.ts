import { Currency, MinorUnits, assertMinorUnits, formatMoney } from '../../../shared/domain/money';
import { PaymentBelowMinimumError } from './errors';

/**
 * Business rule: an order cannot be paid if its total is below the minimum
 * for the order's currency. The minimum is expressed in minor units
 * (kopecks for RUB, cents for USD/EUR).
 */
export const MIN_PAYMENT_MINOR: Readonly<Record<Currency, MinorUnits>> = {
  RUB: 10_000, // 100 RUB
  USD: 200, // 2 USD
  EUR: 200, // 2 EUR
};

/**
 * Enforced in Payment.create — i.e. before any provider interaction and for
 * every payment method. Orders below the minimum can still be placed and
 * canceled (stock is returned), they just cannot be paid.
 */
export function ensurePayableAmount(amountMinor: MinorUnits, currency: Currency): void {
  assertMinorUnits(amountMinor, 'amountMinor');
  const minimum = MIN_PAYMENT_MINOR[currency];
  if (amountMinor < minimum) {
    throw new PaymentBelowMinimumError(
      `Payment amount ${formatMoney(amountMinor, currency)} is below the minimum of ${formatMoney(minimum, currency)}`,
      { amountMinor, currency, minimumMinor: minimum },
    );
  }
}
