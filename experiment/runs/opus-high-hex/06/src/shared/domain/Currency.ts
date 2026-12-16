import { ValidationError } from './errors';

/** Поддерживаемые валюты (ISO 4217). */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;

export type Currency = (typeof CURRENCIES)[number];

/**
 * У всех поддерживаемых валют две цифры после запятой, поэтому суммы хранятся
 * целым числом минимальных единиц: копейки для RUB, центы для USD и EUR.
 */
export const MINOR_UNITS_PER_MAJOR: Readonly<Record<Currency, number>> = { RUB: 100, USD: 100, EUR: 100 };

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: unknown, field = 'currency'): Currency {
  if (!isCurrency(value)) {
    throw new ValidationError(`${field} must be one of ${CURRENCIES.join(', ')}`, 'UNSUPPORTED_CURRENCY');
  }
  return value;
}
