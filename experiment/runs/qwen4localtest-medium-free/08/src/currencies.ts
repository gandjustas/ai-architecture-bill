export const CURRENCIES = ["RUB", "USD", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && (CURRENCIES as readonly string[]).includes(value);
}

/**
 * Минимальная сумма заказа, которую можно оплатить (в копейках/центах).
 * 100 RUB или эквивалент: 2 USD / 2 EUR.
 */
export const MIN_PAYABLE_CENTS: Record<Currency, number> = {
  RUB: 100_00,
  USD: 2_00,
  EUR: 2_00,
};