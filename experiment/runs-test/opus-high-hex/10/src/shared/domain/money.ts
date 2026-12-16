import { ValidationError } from './errors';

/** Суммы во всех контекстах хранятся целым числом копеек. */
export type Kopecks = number;

export function assertKopecks(value: unknown, field = 'amount'): asserts value is Kopecks {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError('invalid_amount', `${field} must be a non-negative integer number of kopecks`, { field });
  }
}

export function assertPositiveInt(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError('invalid_quantity', `${field} must be a positive integer`, { field });
  }
}

/**
 * Валюта цены, заказа и платежа. Все поддерживаемые валюты имеют две дробные
 * цифры, поэтому суммы везде хранятся целым числом минимальных единиц
 * (копейки, центы, евроценты) — поля с суффиксом Kopecks означают именно это.
 */
export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export const DEFAULT_CURRENCY: Currency = 'RUB';

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: unknown, field = 'currency'): Currency {
  const normalized = typeof value === 'string' ? value.trim().toUpperCase() : value;
  if (!isCurrency(normalized)) {
    throw new ValidationError('invalid_currency', `${field} must be one of: ${CURRENCIES.join(', ')}`, { field });
  }
  return normalized;
}
