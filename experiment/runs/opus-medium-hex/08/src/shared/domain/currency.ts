import { ValidationError } from './errors';

/** Поддерживаемые валюты (ISO 4217). У всех — 2 знака после запятой. */
export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

/** Сколько минимальных единиц (копеек/центов) в одной основной единице валюты. */
export const MINOR_UNITS_PER_MAJOR: Record<Currency, number> = { RUB: 100, USD: 100, EUR: 100 };

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: unknown): Currency {
  if (!isCurrency(value)) {
    throw new ValidationError(`Валюта должна быть одной из: ${CURRENCIES.join(', ')}`, 'UNSUPPORTED_CURRENCY');
  }
  return value;
}
