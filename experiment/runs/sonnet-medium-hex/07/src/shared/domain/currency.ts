import { ValidationError } from './errors';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Суммы хранятся в минорных единицах валюты (копейки, центы) целым числом. */
export function parseCurrency(value: unknown): Currency {
  if (typeof value !== 'string' || !(CURRENCIES as readonly string[]).includes(value)) {
    throw new ValidationError(`currency: допустимо ${CURRENCIES.join(', ')}`);
  }
  return value as Currency;
}
