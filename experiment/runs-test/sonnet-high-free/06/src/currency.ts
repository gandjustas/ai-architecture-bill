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

/**
 * Business rule: an order is payable only if its total is at least this many minor units
 * (100 RUB, 2 USD, 2 EUR). Smaller orders can still be cancelled.
 */
export const MIN_PAYABLE_MINOR: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};
