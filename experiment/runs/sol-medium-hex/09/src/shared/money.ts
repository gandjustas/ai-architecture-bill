import { AppError } from './errors.js';

export type Currency = 'RUB' | 'USD' | 'EUR';

export interface Money {
  amountMinor: number;
  currency: Currency;
}

export function parseCurrency(value: unknown): Currency {
  if (value === 'RUB' || value === 'USD' || value === 'EUR') {
    return value;
  }
  throw new AppError('INVALID_INPUT', 'Currency must be RUB, USD or EUR');
}
