import { badRequest } from "./errors";
import { Currency } from "./currency";

// Все суммы — целые числа в минимальных единицах валюты; проценты считаются целочисленно (округление вниз).

/** Порог скидки 10%: «больше 5000 рублей»; для USD/EUR — эквивалент по тому же курсу, что и минимум оплаты (1:50) = 100. */
export const BULK_THRESHOLD_MINOR: Record<Currency, number> = { RUB: 500000, USD: 10000, EUR: 10000 };
export const BULK_PERCENT = 10;

export const PROMO_CODES: Record<string, number> = { SALE20: 20 };
export const MAX_DISCOUNT_PERCENT = 50;

export function normalizePromo(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw badRequest("promoCode должен быть строкой");
  const code = v.trim().toUpperCase();
  if (!(code in PROMO_CODES)) throw badRequest("Неизвестный промокод");
  return code;
}

export interface Pricing {
  subtotal: number;
  discount: number;
  total: number;
  percent: number;
  promoCode: string | null;
}

/** Скидки не складываются — берётся большая; скидка не больше 50% суммы. */
export function computePricing(subtotal: number, currency: Currency, promoCode: string | null): Pricing {
  const bulk = subtotal > BULK_THRESHOLD_MINOR[currency] ? BULK_PERCENT : 0;
  const promo = promoCode ? PROMO_CODES[promoCode] : 0;
  const percent = Math.min(Math.max(bulk, promo), MAX_DISCOUNT_PERCENT);
  const discount = Math.floor((subtotal * percent) / 100);
  return { subtotal, discount, total: subtotal - discount, percent, promoCode };
}
