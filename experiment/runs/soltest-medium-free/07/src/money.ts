export type Currency = 'RUB' | 'USD' | 'EUR';

export function isCurrency(value: unknown): value is Currency {
  return value === 'RUB' || value === 'USD' || value === 'EUR';
}

export function formatAmount(totalCents: string): string {
  const cents = totalCents.padStart(3, '0');
  return `${cents.slice(0, -2)}.${cents.slice(-2)}`;
}
