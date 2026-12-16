export const SUPPORTED_CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];
export const DEFAULT_CURRENCY = 'RUB';

/**
 * Минимальная сумма платежа (в минорных единицах):
 * 100.00 RUB, 2.00 USD или 2.00 EUR.
 */
export const MIN_PAYMENT_UNITS: Record<Currency, number> = {
  RUB: 10000,
  USD: 200,
  EUR: 200,
};

export function minPaymentUnits(currency: string): number {
  return (MIN_PAYMENT_UNITS as Record<string, number>)[currency] ?? MIN_PAYMENT_UNITS.RUB;
}

export function minPaymentMessage(currency: string): string {
  const units = minPaymentUnits(currency);
  return `Минимальная сумма оплаты — ${(units / 100).toFixed(2)} ${currency}`;
}
