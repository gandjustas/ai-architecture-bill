import type { Currency } from '../../shared/domain/money';
import { MixedCurrenciesError } from './errors';

/**
 * Правило контекста orders: все позиции заказа — в одной валюте.
 * Возвращает общую валюту или null для пустого набора.
 */
export function commonCurrency(currencies: readonly Currency[]): Currency | null {
  const distinct = [...new Set(currencies)];
  if (distinct.length > 1) throw new MixedCurrenciesError(distinct.sort());
  return distinct[0] ?? null;
}
