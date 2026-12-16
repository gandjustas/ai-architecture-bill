export type Currency = 'RUB' | 'USD' | 'EUR';

export function isCurrency(value: unknown): value is Currency {
  return value === 'RUB' || value === 'USD' || value === 'EUR';
}
