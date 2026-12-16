import { Currency, isCurrency } from '../shared/currency';

/**
 * Minimum payable amount per currency (in minor units).
 * 100 RUB (10 000 kopecks), 2 USD (200 cents), 2 EUR (200 cents).
 * Orders below the minimum cannot be paid.
 */
export const MINIMUM_PAYABLE_AMOUNTS: Readonly<Record<Currency, number>> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

/** Returns the minimum payable amount in minor units for the given currency. */
export function minimumPayableAmount(currency: Currency): number {
  if (!isCurrency(currency)) throw new Error(`Unsupported currency: ${currency}`);
  return MINIMUM_PAYABLE_AMOUNTS[currency];
}

/** True when the amount is payable for the given currency. */
export function isPayableAmount(currency: Currency, amountKopecks: number): boolean {
  if (!isCurrency(currency)) return false;
  return Number.isInteger(amountKopecks) && amountKopecks >= MINIMUM_PAYABLE_AMOUNTS[currency];
}

/** Formats minor units as major units (e.g. 10000 RUB → "100.00 RUB"). */
export function formatMinorUnits(amountKopecks: number, currency: Currency): string {
  return `${(amountKopecks / 100).toFixed(2)} ${currency}`;
}
