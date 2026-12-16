import { Currency } from '../../shared/domain/currency';
import { ConflictError } from '../../shared/domain/errors';

export class MixedCurrenciesError extends ConflictError {
  constructor(currencies: readonly Currency[]) {
    super(
      `В одном заказе нельзя смешивать товары в разных валютах (${[...new Set(currencies)].join(', ')})`,
      'MIXED_CURRENCIES',
    );
  }
}

/** Правило: корзина и заказ — в одной валюте. Возвращает эту валюту (null для пустого набора). */
export function singleCurrencyOf(currencies: readonly Currency[]): Currency | null {
  const distinct = [...new Set(currencies)];
  if (distinct.length > 1) {
    throw new MixedCurrenciesError(distinct);
  }
  return distinct[0] ?? null;
}
