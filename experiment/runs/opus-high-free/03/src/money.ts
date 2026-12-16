/**
 * Money is always an integer amount in minor units of its currency
 * (kopecks for RUB, cents for USD/EUR) together with an ISO 4217 code.
 * Amounts in different currencies are never added together.
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** ISO 4217 exponent: number of minor-unit digits. */
const EXPONENT: Record<Currency, number> = { RUB: 2, USD: 2, EUR: 2 };

/** Largest accepted single price, in minor units (1 bn major units). */
export const MAX_PRICE_MINOR = 100_000_000_000;

/** Decimal string without floating point, e.g. 123450 RUB -> "1234.50" (PayPal API format). */
export function minorToDecimalString(amountMinor: number, currency: Currency): string {
  const exponent = EXPONENT[currency];
  if (exponent === 0) return String(amountMinor);
  const factor = 10 ** exponent;
  const major = Math.floor(amountMinor / factor);
  const minor = String(amountMinor % factor).padStart(exponent, '0');
  return `${major}.${minor}`;
}

/** Human-readable amount for messages, e.g. "1 234,50 ₽", "12,00 $". */
export function formatMoney(amountMinor: number, currency: Currency): string {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency }).format(
    Number(minorToDecimalString(amountMinor, currency)),
  );
}
