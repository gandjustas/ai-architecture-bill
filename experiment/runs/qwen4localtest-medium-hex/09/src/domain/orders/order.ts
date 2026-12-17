/**
 * Order aggregate of the "orders" bounded context.
 * Order items snapshot product name and price at the moment of checkout.
 * All items of one order share a single currency.
 *
 * Order pricing:
 *   subtotalCents = sum(price * quantity)
 *   discountCents = discount applied to the subtotal (see rules below)
 *   totalCents    = subtotalCents - discountCents
 *
 * Discount rules:
 * - RUB orders whose subtotal exceeds 5000 rubles (500000 kopecks) get 10%;
 * - promo code SALE20 gives 20%;
 * - discounts are never stacked: the larger one is applied;
 * - the discount can never exceed 50% of the subtotal.
 */
import { Currency } from '../shared/currency';
import { DEFAULT_REGION } from '../shared/actor';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: string;
  name: string;
  priceCents: number;
  quantity: number;
}

export interface Order {
  id: string;
  userId: string;
  items: OrderItem[];
  /** Sum of price * quantity over all items, in minor units. */
  subtotalCents: number;
  /** Discount applied to the subtotal, in minor units. */
  discountCents: number;
  /** Promo code entered by the buyer at checkout, if any. */
  promoCode: string | null;
  /** Amount actually payable: subtotal minus discount. */
  totalCents: number;
  currency: Currency;
  /**
   * Delivery region of the order, taken from the delivery address the
   * buyer provides at checkout. Scopes staff access.
   */
  deliveryRegion: string;
  /** Assembly stage flag: once set, the order can no longer be cancelled. */
  assemblyStarted: boolean;
  status: OrderStatus;
  createdAt: Date;
}

/** Subtotal above which the big-order discount applies (5000.00 RUB). */
export const BIG_ORDER_THRESHOLD_CENTS = 500_000;

/** Discount percent for orders above the big-order threshold. */
export const BIG_ORDER_DISCOUNT_PERCENT = 10;

/** The discount can never exceed this percent of the subtotal. */
export const MAX_DISCOUNT_PERCENT = 50;

/** Known promo codes and their discount percents. */
export const PROMO_CODES: Readonly<Record<string, number>> = {
  SALE20: 20,
};

/**
 * Applies a discount percent to a subtotal, capping the result at
 * MAX_DISCOUNT_PERCENT (and at 50% of the subtotal).
 */
export function applyDiscountPercent(subtotalCents: number, percent: number): number {
  const cappedPercent = Math.min(percent, MAX_DISCOUNT_PERCENT);
  const rawDiscount = Math.round((subtotalCents * cappedPercent) / 100);
  return Math.min(rawDiscount, Math.floor(subtotalCents / 2));
}

export interface DiscountResult {
  discountCents: number;
  /** Percent that was effectively applied (0 when no discount). */
  percent: number;
  promoCode: string | null;
}

/**
 * Pure discount calculation. Discounts are not stacked: the larger
 * applicable percent wins. The 10% big-order rule is denominated in
 * rubles, so it applies to RUB orders only.
 */
export function calculateDiscount(
  subtotalCents: number,
  currency: Currency,
  promoCode?: string | null,
): DiscountResult {
  let percent = 0;
  if (currency === 'RUB' && subtotalCents > BIG_ORDER_THRESHOLD_CENTS) {
    percent = BIG_ORDER_DISCOUNT_PERCENT;
  }
  if (promoCode) {
    percent = Math.max(percent, PROMO_CODES[promoCode] ?? 0);
  }
  return {
    discountCents: applyDiscountPercent(subtotalCents, percent),
    percent,
    promoCode: promoCode ?? null,
  };
}

export function createOrder(
  userId: string,
  items: OrderItem[],
  id: string,
  currency: Currency,
  promoCode?: string | null,
  deliveryRegion: string = DEFAULT_REGION,
): Order {
  if (items.length === 0) {
    throw new Error('Cannot create an order without items');
  }
  const subtotalCents = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  const { discountCents, promoCode: appliedPromo } = calculateDiscount(subtotalCents, currency, promoCode);
  const totalCents = subtotalCents - discountCents;
  return {
    id,
    userId,
    items,
    subtotalCents,
    discountCents,
    promoCode: appliedPromo,
    totalCents,
    currency,
    deliveryRegion,
    assemblyStarted: false,
    status: 'pending',
    createdAt: new Date(),
  };
}