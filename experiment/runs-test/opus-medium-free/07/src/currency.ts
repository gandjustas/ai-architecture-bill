/**
 * Supported currencies. All amounts are stored as integers in minor units
 * (kopecks for RUB, cents for USD/EUR); every supported currency has 2 decimals.
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export const DEFAULT_CURRENCY: Currency = 'RUB';

export function isCurrency(v: unknown): v is Currency {
  return typeof v === 'string' && (CURRENCIES as readonly string[]).includes(v);
}

/** Business rule: an order cannot be paid if its total is below this amount (minor units). */
export const MIN_PAYMENT_AMOUNT: Record<Currency, number> = {
  RUB: 100_00, // 100 ₽
  USD: 2_00, // 2 $
  EUR: 2_00, // 2 €
};

const SYMBOLS: Record<Currency, string> = { RUB: '₽', USD: '$', EUR: '€' };

/** Human-readable amount, e.g. "45.00 ₽", "12.50 $". */
export function formatMoney(minor: number, currency: Currency): string {
  const major = Math.floor(minor / 100);
  const rest = String(minor % 100).padStart(2, '0');
  return `${major}.${rest} ${SYMBOLS[currency]}`;
}
