import { z } from 'zod';

/**
 * Money is stored as an integer number of minor units (kopecks, cents) together with an
 * ISO 4217 currency code. Amounts in different currencies are never added together.
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DEFAULT_CURRENCY: Currency = 'RUB';

const CURRENCY_INFO: Record<Currency, { minorDigits: number; symbol: string }> = {
  RUB: { minorDigits: 2, symbol: '₽' },
  USD: { minorDigits: 2, symbol: '$' },
  EUR: { minorDigits: 2, symbol: '€' },
};

export const currencySchema = z.enum(CURRENCIES);

/** An amount in minor units: a non-negative safe integer. */
export const minorAmountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** 3998 RUB → "39.98" (the decimal form payment APIs such as PayPal expect). */
export function minorToDecimal(minor: number, currency: Currency): string {
  const digits = CURRENCY_INFO[currency].minorDigits;
  if (digits === 0) return String(minor);
  const factor = 10 ** digits;
  const major = Math.floor(minor / factor);
  const rest = minor % factor;
  return `${major}.${rest.toString().padStart(digits, '0')}`;
}

/** Human-readable amount for messages: "39.98 ₽", "12.50 $". */
export function formatMoney(minor: number, currency: Currency): string {
  return `${minorToDecimal(minor, currency)} ${CURRENCY_INFO[currency].symbol}`;
}
