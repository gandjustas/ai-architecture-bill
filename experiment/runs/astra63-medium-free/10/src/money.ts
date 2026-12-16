import { z } from 'zod';

export const currencySchema = z.enum(['RUB', 'USD', 'EUR']);
export type Currency = z.infer<typeof currencySchema>;

export type Money = {
  amountMinor: number;
  currency: Currency;
};

// Все поддерживаемые валюты имеют две цифры после десятичного разделителя.
export function decimalAmount(amountMinor: number) {
  const digits = String(amountMinor).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}
