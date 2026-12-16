export type Currency = 'RUB' | 'USD' | 'EUR';

export function normalizeRegion(value: unknown): string {
  if (typeof value !== 'string') throw new Failure('invalid', 'Укажите регион');
  const region = value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
  if (!region || region.length > 100 || region.includes('\0'))
    throw new Failure('invalid', 'Укажите регион длиной до 100 символов');
  return region;
}

export function currency(value: unknown): Currency {
  if (value === 'RUB' || value === 'USD' || value === 'EUR') return value;
  throw new Failure('invalid', 'Валюта должна быть RUB, USD или EUR');
}

export class Failure extends Error {
  constructor(readonly kind: 'invalid' | 'unauthorized' | 'forbidden' | 'missing' | 'conflict' | 'declined',
              message: string) {
    super(message);
  }
}

export function positive(value: unknown, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max)
    throw new Failure('invalid', 'Ожидается целое число от 1 до ' + max);
  return value;
}
