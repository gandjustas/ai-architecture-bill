import { ValidationError } from './errors';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;

export type Currency = (typeof CURRENCIES)[number];

const CURRENCY_VALUES: readonly string[] = CURRENCIES;

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && CURRENCY_VALUES.includes(value);
}

/**
 * Money amounts are stored as integer minor units of their currency
 * (kopecks for RUB, cents for USD/EUR). The currency always travels
 * alongside the amount.
 */
export function validateCurrency(raw: unknown): Currency {
  if (!isCurrency(raw)) {
    throw new ValidationError(`currency must be one of: ${CURRENCIES.join(', ')}`);
  }
  return raw;
}
