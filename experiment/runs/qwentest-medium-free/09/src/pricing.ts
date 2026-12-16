import type { Currency } from './validation';

export const PROMO_CODES: Record<string, number> = { SALE20: 20 };

// "Over 5000 rubles" threshold per currency, in minor units (50 USD/EUR equivalent).
export const LARGE_ORDER_THRESHOLD: Record<Currency, number> = {
  RUB: 500000,
  USD: 5000,
  EUR: 5000,
};

export function cappedDiscount(subtotalKopecks: number, percent: number): number {
  const discount = Math.floor((subtotalKopecks * percent) / 100);
  const cap = Math.floor(subtotalKopecks / 2);
  return Math.min(discount, cap);
}

export function computeDiscount(
  subtotalKopecks: number,
  currency: Currency,
  promoCode: string | null
): number {
  let percent = subtotalKopecks > LARGE_ORDER_THRESHOLD[currency] ? 10 : 0;
  if (promoCode) {
    percent = Math.max(percent, PROMO_CODES[promoCode] ?? 0);
  }
  return cappedDiscount(subtotalKopecks, percent);
}