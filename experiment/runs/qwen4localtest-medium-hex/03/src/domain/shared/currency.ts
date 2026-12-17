/** Supported currencies of the shop. Prices are stored in minor units
 *  (kopecks for RUB, cents for USD/EUR) together with the currency code. */

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}