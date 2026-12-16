import { ValidationError } from './errors';

export type Currency = 'RUB' | 'USD' | 'EUR';

const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export function parseCurrency(value: string): Currency {
  if (!CURRENCIES.includes(value as Currency)) {
    throw new ValidationError(`Unsupported currency "${value}", expected one of ${CURRENCIES.join(', ')}`);
  }
  return value as Currency;
}

/** All supported currencies have 2 decimal places; minor units are kopecks/cents. */
export function toMajorUnits(minorUnits: number): string {
  return (minorUnits / 100).toFixed(2);
}
