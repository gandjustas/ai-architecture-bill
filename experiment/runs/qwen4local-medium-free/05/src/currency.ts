export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;

export type Currency = (typeof CURRENCIES)[number];

export function isCurrency(value: unknown): value is Currency {
  return (
    typeof value === 'string' &&
    (CURRENCIES as readonly string[]).includes(value.toUpperCase())
  );
}

/**
 * Minimum payable amount per currency, in cents.
 * Business rule: an order below the minimum cannot be paid.
 * 100 RUB / 2 USD / 2 EUR.
 */
export const MIN_AMOUNT_CENTS: Record<Currency, number> = {
  RUB: 10000,
  USD: 200,
  EUR: 200,
};