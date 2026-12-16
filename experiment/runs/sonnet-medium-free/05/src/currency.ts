import { badRequest } from "./errors";

export const CURRENCIES = ["RUB", "USD", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export function currencyField(v: unknown): Currency {
  if (typeof v !== "string" || !(CURRENCIES as readonly string[]).includes(v)) {
    throw badRequest(`currency должна быть одной из: ${CURRENCIES.join(", ")}`);
  }
  return v as Currency;
}

/** Минимальная сумма оплаты заказа в минимальных единицах валюты: 100 руб., 2 USD, 2 EUR. */
export const MIN_PAYMENT_MINOR: Record<Currency, number> = { RUB: 10000, USD: 200, EUR: 200 };
