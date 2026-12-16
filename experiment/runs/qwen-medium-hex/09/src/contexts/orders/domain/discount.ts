import { ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';

const LARGE_ORDER_THRESHOLD_MINOR: Record<Currency, number> = {
  RUB: 500000,
  USD: 10000,
  EUR: 10000,
};

const PROMO_CODE_PERCENTS: Record<string, number> = {
  SALE20: 20,
};

const LARGE_ORDER_PERCENT = 10;
const MAX_DISCOUNT_PERCENT = 50;

export function calculateDiscountKopecks(
  subtotalKopecks: number,
  currency: Currency,
  promoCode: string | null
): number {
  let percent = 0;
  if (subtotalKopecks > LARGE_ORDER_THRESHOLD_MINOR[currency]) {
    percent = LARGE_ORDER_PERCENT;
  }
  if (promoCode !== null) {
    const promoPercent = PROMO_CODE_PERCENTS[promoCode];
    if (promoPercent === undefined) {
      throw new ValidationError(`Unknown promo code "${promoCode}"`);
    }
    percent = Math.max(percent, promoPercent);
  }
  percent = Math.min(percent, MAX_DISCOUNT_PERCENT);
  return Math.floor((subtotalKopecks * percent) / 100);
}
