import { HttpError } from './errors';

const MAX_INT = 2147483647;

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, `${field} must be a non-empty string`);
  }
  return value.trim();
}

export function requireInt(
  value: unknown,
  field: string,
  min: number,
  max: number = MAX_INT
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function requireId(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new HttpError(400, `${field} must be a positive integer`);
  }
  return n;
}

export function requireEmail(value: unknown): string {
  const email = requireString(value, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'email is invalid');
  }
  return email;
}

export type Currency = 'RUB' | 'USD' | 'EUR';

// Minimum payable order amount in minor units: 100 RUB, 2 USD, 2 EUR.
export const MIN_PAYABLE_AMOUNT: Record<Currency, number> = {
  RUB: 10000,
  USD: 200,
  EUR: 200,
};

export function requireCurrency(value: unknown): Currency {
  if (value !== 'RUB' && value !== 'USD' && value !== 'EUR') {
    throw new HttpError(400, "currency must be 'RUB', 'USD' or 'EUR'");
  }
  return value;
}

export function requireCardNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{16}$/.test(value)) {
    throw new HttpError(400, 'cardNumber must be a 16-digit string');
  }
  return value;
}