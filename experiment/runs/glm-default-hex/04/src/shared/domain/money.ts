import { ValidationError } from './errors';

/**
 * Money is always an integer amount of minor units — kopecks for RUB, cents
 * for USD/EUR (all supported currencies have 2 decimal places). Floating
 * point never touches amounts. Every monetary value carries an explicit
 * currency; currencies are never mixed or converted inside the service.
 */

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

export function assertCurrency(value: unknown, field = 'currency'): asserts value is Currency {
  if (!isCurrency(value)) {
    throw new ValidationError(`"${field}" must be one of: ${CURRENCIES.join(', ')}`, { field, value });
  }
}

/** Minor units: kopecks for RUB, cents for USD/EUR. */
export type MinorUnits = number;

export function isMinorUnits(value: unknown): value is MinorUnits {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

export function assertMinorUnits(value: unknown, field: string): asserts value is MinorUnits {
  if (!isMinorUnits(value)) {
    throw new ValidationError(
      `"${field}" must be a non-negative integer amount of minor units`,
      { field, value },
    );
  }
}

/** "123.45 RUB" — for messages and notifications only, never for storage. */
export function formatMoney(amountMinor: MinorUnits, currency: Currency): string {
  return `${(amountMinor / 100).toFixed(2)} ${currency}`;
}
