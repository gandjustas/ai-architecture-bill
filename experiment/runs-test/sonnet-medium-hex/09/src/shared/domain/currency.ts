import { validation } from './errors';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export const DEFAULT_CURRENCY: Currency = 'RUB';

export function parseCurrency(value: unknown): Currency {
  if (typeof value !== 'string' || !(CURRENCIES as readonly string[]).includes(value)) {
    throw validation(`currency must be one of: ${CURRENCIES.join(', ')}`);
  }
  return value as Currency;
}

/** Amount in minor units (kopecks / cents) formatted as "123.45". All supported currencies have 2 decimals. */
export function formatMoney(amountCents: number, currency: Currency): string {
  return `${(amountCents / 100).toFixed(2)} ${currency}`;
}
