import { z } from 'zod';

export const currencySchema = z.enum(['RUB', 'USD', 'EUR']);
export type Currency = z.infer<typeof currencySchema>;
export type Money = Readonly<{ minor: number; currency: Currency }>;

export function decimalAmount(minor: number) {
  const digits = String(minor).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

export function displayAmount({ minor, currency }: Money) {
  return decimalAmount(minor) + ' ' + (currency === 'RUB' ? '₽' : currency);
}
