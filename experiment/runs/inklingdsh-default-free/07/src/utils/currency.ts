import { CURRENCIES, Currency } from '../types';
import { badRequest } from '../errors';

/**
 * Minimum order amount that may be paid, in minor units per currency.
 * 100 RUB = 10 000 kopecks; 2 USD = 200 cents; 2 EUR = 200 cents.
 */
export const MIN_PAYMENT_AMOUNTS: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

/**
 * Enforces the minimum order amount for payment. Throws a 400 when the
 * amount is below the threshold for the currency of the order.
 */
export function assertMinimumPayment(totalKopecks: number, currency: Currency): void {
  const min = MIN_PAYMENT_AMOUNTS[currency];
  if (totalKopecks < min) {
    throw badRequest(
      `Order amount is below the minimum payable amount (${min / 100} ${currency})`,
      { minimum_amount: min, currency }
    );
  }
}

/**
 * Normalizes a currency input: trims and uppercases it, defaults to 'RUB'
 * when absent. Throws a 400 if unsupported.
 */
export function normalizeCurrency(value: unknown, field = 'currency'): Currency {
  if (value === undefined || value === null || value === '') return 'RUB';
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if ((CURRENCIES as readonly string[]).includes(raw)) {
    return raw as Currency;
  }
  throw badRequest(`${field} must be one of: ${CURRENCIES.join(', ')}`);
}
