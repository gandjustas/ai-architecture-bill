import { HttpError } from './errors';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;

export type Currency = (typeof CURRENCIES)[number];

/** У всех поддерживаемых валют минорная единица — 1/100 (копейки, центы). */
export const MINOR_UNIT_EXPONENT = 2;

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: unknown, field = 'currency'): Currency {
  if (!isCurrency(value)) {
    throw new HttpError(
      400,
      `Поле "${field}" должно быть одной из валют: ${CURRENCIES.join(', ')}`,
    );
  }
  return value;
}

/** Человекочитаемая сумма: минорные единицы → «2999.00 RUB». */
export function formatAmount(amountMinor: number, currency: Currency): string {
  return `${(amountMinor / 100).toFixed(MINOR_UNIT_EXPONENT)} ${currency}`;
}
