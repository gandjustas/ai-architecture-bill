import type { Currency } from '../../../shared/currency.js';

/**
 * Minimum order total (in minor units) that may be paid, per currency.
 * 100 RUB = 10000 minor units; 2 USD / 2 EUR = 200 minor units.
 */
export const MIN_PAYMENT_MINOR_UNITS: Record<Currency, number> = {
  RUB: 10000,
  USD: 200,
  EUR: 200,
};

export function minPayableAmount(currency: Currency): number {
  return MIN_PAYMENT_MINOR_UNITS[currency];
}

/** Human-readable amount, e.g. 10000 RUB → "100.00 RUB". */
export function formatMinorAmount(amountMinor: number, currency: Currency): string {
  return `${(amountMinor / 100).toFixed(2)} ${currency}`;
}
