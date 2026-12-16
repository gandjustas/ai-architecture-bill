import { validation } from './errors';

/** Amount of money in minor units of its currency: kopecks, cents (integer, non-negative). */
export type Kopecks = number;

export function assertKopecks(value: unknown, field = 'amount'): asserts value is Kopecks {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw validation(`${field} must be a non-negative integer amount in kopecks`);
  }
}

export function assertPositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw validation(`${field} must be a positive integer`);
  }
}

export function assertNonNegativeInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw validation(`${field} must be a non-negative integer`);
  }
}

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export const DEFAULT_CURRENCY: Currency = 'RUB';

/** Parses a currency code; an omitted value means the default currency (RUB). */
export function parseCurrency(value: unknown, field = 'currency'): Currency {
  if (value === undefined || value === null) return DEFAULT_CURRENCY;
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!(CURRENCIES as readonly string[]).includes(code)) {
    throw validation(`${field} must be one of: ${CURRENCIES.join(', ')}`);
  }
  return code as Currency;
}

/** All supported currencies have 2 decimal places: 12345 -> "123.45". */
export const minorToDecimal = (minor: number): string =>
  `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;

export const formatMoney = (minor: number, currency: Currency | string): string => `${minorToDecimal(minor)} ${currency}`;
