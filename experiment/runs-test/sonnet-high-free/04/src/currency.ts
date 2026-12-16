import { badRequest } from './errors.js';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** All supported currencies have two decimal places: prices and amounts are stored in minor units. */
export function parseCurrency(value: unknown, field = 'currency'): Currency {
  if (typeof value !== 'string' || !(CURRENCIES as readonly string[]).includes(value)) {
    throw badRequest(`Field "${field}" must be one of ${CURRENCIES.join(', ')}`);
  }
  return value as Currency;
}

/** 12345 -> "123.45" (minor units to a decimal string). */
export function minorToDecimal(minor: number): string {
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

export const formatMoney = (minor: number, currency: Currency): string =>
  `${minorToDecimal(minor)} ${currency}`;
