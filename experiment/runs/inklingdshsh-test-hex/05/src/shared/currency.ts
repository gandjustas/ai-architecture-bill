import { ValidationError } from './errors.js';

/** Currency codes supported by the service. */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export function assertValidCurrency(value: unknown): asserts value is Currency {
  if (typeof value !== 'string' || !CURRENCIES.includes(value as Currency)) {
    throw new ValidationError(`currency must be one of: ${CURRENCIES.join(', ')}`);
  }
}

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && CURRENCIES.includes(value as Currency);
}
