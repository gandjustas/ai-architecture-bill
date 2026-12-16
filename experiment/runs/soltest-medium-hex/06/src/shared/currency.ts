import { AppError } from './errors';

export type Currency = 'RUB' | 'USD' | 'EUR';

export function parseCurrency(value: unknown): Currency {
  if (value === 'RUB' || value === 'USD' || value === 'EUR') return value;
  throw new AppError('INVALID_INPUT', 'Currency must be RUB, USD or EUR');
}
