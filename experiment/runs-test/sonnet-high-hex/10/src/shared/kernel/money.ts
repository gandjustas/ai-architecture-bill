import { validationError } from './errors';

/**
 * Supported currencies. All of them have two decimal places, so every amount in the
 * system is an integer number of minor units (kopecks for RUB, cents for USD and EUR).
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DEFAULT_CURRENCY: Currency = 'RUB';

export function parseCurrency(raw: unknown): Currency {
  if (typeof raw === 'string' && (CURRENCIES as readonly string[]).includes(raw)) {
    return raw as Currency;
  }
  throw validationError('invalid_currency', `currency must be one of: ${CURRENCIES.join(', ')}`);
}

/** "12345" minor units of USD -> "123.45 USD". */
export function formatMoney(minorUnits: number, currency: Currency): string {
  const whole = Math.floor(minorUnits / 100);
  const fraction = String(minorUnits % 100).padStart(2, '0');
  return `${whole}.${fraction} ${currency}`;
}
