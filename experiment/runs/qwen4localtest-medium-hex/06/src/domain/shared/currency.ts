/** Supported currencies of the shop. Prices are stored in minor units
 *  (kopecks for RUB, cents for USD/EUR) together with the currency code. */

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

/**
 * Minimum payable order amount per currency, in minor units:
 * 100 RUB = 10000 kopecks, 2 USD = 200 cents, 2 EUR = 200 cents.
 * Orders below the threshold cannot be paid.
 */
export const MIN_PAYABLE_AMOUNTS: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

/** Formats a minor-unit amount for human-readable messages, e.g. "100.00 RUB". */
export function formatAmount(cents: number, currency: Currency): string {
  return `${(cents / 100).toFixed(2)} ${currency}`;
}