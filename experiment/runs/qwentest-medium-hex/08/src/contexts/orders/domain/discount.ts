import { Currency } from '../../../shared/currency';
import { ValidationError } from '../../../shared/errors';

const PROMO_DISCOUNTS: Record<string, number> = {
  SALE20: 20,
};

const LARGE_ORDER_THRESHOLD_KOPECKS = 500000;
const LARGE_ORDER_DISCOUNT_PERCENT = 10;
const MAX_DISCOUNT_PERCENT = 50;

export function parsePromoCode(input: unknown): string | null {
  if (input === undefined || input === null || input === '') {
    return null;
  }
  if (typeof input !== 'string') {
    throw new ValidationError('promoCode must be a string');
  }
  const code = input.trim();
  if (code === '') {
    return null;
  }
  if (!(code in PROMO_DISCOUNTS)) {
    throw new ValidationError('unknown promo code');
  }
  return code;
}

export function discountPercent(
  baseTotalKopecks: number,
  currency: Currency,
  promoCode: string | null,
): number {
  let percent = 0;
  if (currency === 'RUB' && baseTotalKopecks > LARGE_ORDER_THRESHOLD_KOPECKS) {
    percent = LARGE_ORDER_DISCOUNT_PERCENT;
  }
  if (promoCode) {
    percent = Math.max(percent, PROMO_DISCOUNTS[promoCode]);
  }
  return Math.min(percent, MAX_DISCOUNT_PERCENT);
}

export function calculateDiscount(
  baseTotalKopecks: number,
  currency: Currency,
  promoCode: string | null,
): number {
  const percent = discountPercent(baseTotalKopecks, currency, promoCode);
  const discount = Math.floor((baseTotalKopecks * percent) / 100);
  return Math.min(discount, Math.floor((baseTotalKopecks * MAX_DISCOUNT_PERCENT) / 100));
}
