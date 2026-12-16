import { CURRENCIES, Currency } from '../types';
import { badRequest } from '../errors';

/**
 * Normalizes a currency input: trims and uppercases it, defaults to 'RUB'
 * when absent. Throws a 400 if unsupported.
 */
export function normalizeCurrency(value: unknown, field = 'currency'): Currency {
  if (value === undefined || value === null || value === '') return 'RUB';
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if ((CURRENCIES as readonly string[]).includes(raw)) {
    return raw as Currency;
  }
  throw badRequest(`${field} must be one of: ${CURRENCIES.join(', ')}`);
}
