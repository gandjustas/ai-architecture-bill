import { z } from 'zod';

/**
 * Поддерживаемые валюты. Суммы везде хранятся в минимальных единицах валюты
 * (копейки, центы, евроценты). Поля по историческим причинам называются *Kopecks.
 * У всех трёх валют 2 знака после запятой (ISO 4217 minor unit = 2).
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const currencySchema = z.enum(CURRENCIES);

const MINOR_UNIT_DIGITS: Record<Currency, number> = { RUB: 2, USD: 2, EUR: 2 };
const SYMBOLS: Record<Currency, string> = { RUB: '₽', USD: '$', EUR: '€' };

/** Минимальные единицы -> десятичная строка ("1234.50"). */
export function minorToDecimalString(amount: number, currency: Currency): string {
  const digits = MINOR_UNIT_DIGITS[currency];
  const factor = 10 ** digits;
  const major = Math.trunc(amount / factor);
  const minor = amount % factor;
  return digits === 0 ? String(major) : `${major}.${String(minor).padStart(digits, '0')}`;
}

/** Десятичная строка -> минимальные единицы. */
export function decimalStringToMinor(value: string, currency: Currency): number {
  const digits = MINOR_UNIT_DIGITS[currency];
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || (match[2] ?? '').length > digits) throw new Error(`Invalid ${currency} amount: ${value}`);
  return Number(match[1]) * 10 ** digits + Number((match[2] ?? '').padEnd(digits, '0') || '0');
}

/**
 * Минимальная сумма заказа для оплаты, в минимальных единицах валюты:
 * 100 RUB или фиксированный эквивалент 2 USD / 2 EUR (по курсу не пересчитывается).
 */
export const MIN_PAYABLE_AMOUNT: Record<Currency, number> = { RUB: 100_00, USD: 2_00, EUR: 2_00 };

export function formatMoney(amount: number, currency: Currency): string {
  return `${minorToDecimalString(amount, currency)} ${SYMBOLS[currency]}`;
}
