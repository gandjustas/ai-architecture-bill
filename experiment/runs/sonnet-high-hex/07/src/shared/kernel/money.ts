import { ValidationError } from './errors';

/**
 * Поддерживаемые валюты (published language: нужны всем контекстам).
 * Все суммы в системе - целое число МИНИМАЛЬНЫХ единиц валюты (копейки, центы): так хранятся
 * и передаются между контекстами. Имена полей `...Kopecks` сохранены исторически и означают minor units.
 * У всех перечисленных валют 2 знака после запятой.
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export function parseCurrency(value: unknown): Currency {
  if (typeof value !== 'string' || !(CURRENCIES as readonly string[]).includes(value)) {
    throw new ValidationError(`currency must be one of: ${CURRENCIES.join(', ')}`);
  }
  return value as Currency;
}

/** 12345 -> "123.45 USD" */
export function formatMoney(minorUnits: number, currency: Currency): string {
  const whole = Math.floor(minorUnits / 100);
  const fraction = String(minorUnits % 100).padStart(2, '0');
  return `${whole}.${fraction} ${currency}`;
}
