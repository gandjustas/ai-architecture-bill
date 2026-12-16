import { HttpError } from './errors';

export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;

export type Currency = (typeof CURRENCIES)[number];

/** У всех поддерживаемых валют минорная единица — 1/100 (копейки, центы). */
export const MINOR_UNIT_EXPONENT = 2;

/**
 * Фиксированные тестовые курсы: сколько минорных единиц RUB стоит одна
 * минорная единица валюты (100 ₽ = 2 USD = 2 EUR → курс 50).
 * В реальном сервисе курсы загружались бы из внешнего источника.
 */
export const RUB_RATE_PER_MINOR_UNIT: Record<Currency, number> = {
  RUB: 1,
  USD: 50,
  EUR: 50,
};

/** Минимальная сумма оплаты: 100 ₽ (в минорных единицах RUB). */
export const MIN_PAYMENT_MINOR_RUB = 10_000;

/** Эквивалент суммы в минорных единицах RUB. */
export function toRubMinor(amountMinor: number, currency: Currency): number {
  return amountMinor * RUB_RATE_PER_MINOR_UNIT[currency];
}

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
