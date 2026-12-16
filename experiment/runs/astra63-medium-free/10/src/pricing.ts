import { z } from 'zod';
import type { Money } from './money.js';
import { deliveryAddress } from './region.js';

export const checkoutRequest = z.object({
  delivery_address: deliveryAddress,
  promo_code: z.literal('SALE20').optional()
}).strict();

type PromoCode = z.infer<typeof checkoutRequest>['promo_code'];

export function calculatePrice(subtotal: Money, promoCode?: PromoCode) {
  const volumePercent = subtotal.currency === 'RUB' && subtotal.amountMinor > 500_000 ? 10 : 0;
  const promoPercent = promoCode === 'SALE20' ? 20 : 0;
  const percent = Math.min(50, Math.max(volumePercent, promoPercent));

  // Округляем скидку один раз на весь заказ. BigInt сохраняет точность при умножении.
  const amount = BigInt(subtotal.amountMinor);
  const rounded = (amount * BigInt(percent) + 50n) / 100n;
  const discount = rounded > amount / 2n ? amount / 2n : rounded;
  return {
    subtotal_kopecks: subtotal.amountMinor,
    discount_kopecks: Number(discount),
    total_kopecks: Number(amount - discount),
    promo_code: promoCode ?? null
  };
}
