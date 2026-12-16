import { ValidationError } from './errors';

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function parseCurrency(value: unknown): Currency {
  if (value === 'RUB' || value === 'USD' || value === 'EUR') {
    return value;
  }
  throw new ValidationError('currency must be one of RUB, USD, EUR');
}
