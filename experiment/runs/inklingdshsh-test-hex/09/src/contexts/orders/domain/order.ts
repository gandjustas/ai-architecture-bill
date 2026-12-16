import { ValidationError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/currency.js';
import { requireRegion } from '../../users/domain/user.js';

export const ORDER_STATUSES = ['pending_payment', 'paid', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const INITIAL_ORDER_STATUS: OrderStatus = 'pending_payment';

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  quantity: number;
  /** Unit price snapshot in kopecks at the time of the order. */
  priceKopecks: number;
}

export interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  /** Sum of items before any discount (snapshot prices). */
  subtotalKopecks: number;
  /** Discount applied to the subtotal (0 when none). */
  discountKopecks: number;
  /** Promo code used at placement (normalized, e.g. "SALE20"). */
  promoCode: string | null;
  /** Amount the buyer pays — subtotal − discount. */
  totalKopecks: number;
  /** Currency the order (and its payment/refund) is expressed in. All items
   *  in the order share this currency. */
  currency: Currency;
  items: OrderItem[];
  createdAt: Date;
  paidAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  /** Marker that order assembly has started — cancellation is forbidden once set. */
  assemblyStartedAt: Date | null;
  /** Delivery region derived from the delivery address supplied at checkout.
   *  Null for orders placed before delivery regions existed. */
  deliveryRegion: string | null;
}

export const MAX_DELIVERY_ADDRESS_FIELD_LENGTH = 200;

/** Delivery address supplied by the buyer at checkout. Only the region is stored
 *  on the order (it drives region-scoped access); the rest is validated and discarded. */
export interface DeliveryAddress {
  region: string;
  city?: string;
  street?: string;
  building?: string;
}

/** Validate and normalize the delivery address from the checkout body. */
export function assertValidDeliveryAddress(input: unknown): DeliveryAddress {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ValidationError('deliveryAddress is required (an object with a region)');
  }
  const raw = input as Record<string, unknown>;
  const region = requireRegion(raw.region, 'deliveryAddress.region');
  const optional = (key: string): string | undefined => {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') {
      throw new ValidationError(`deliveryAddress.${key} must be a string`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    if (trimmed.length > MAX_DELIVERY_ADDRESS_FIELD_LENGTH) {
      throw new ValidationError(`deliveryAddress.${key} must be at most ${MAX_DELIVERY_ADDRESS_FIELD_LENGTH} characters`);
    }
    return trimmed;
  };
  return {
    region,
    city: optional('city'),
    street: optional('street'),
    building: optional('building'),
  };
}

export function assertValidQuantity(quantity: unknown): asserts quantity is number {
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
    throw new ValidationError('quantity must be a positive integer');
  }
}

export const MAX_CANCELLATION_REASON_LENGTH = 500;

/** The caller must always pass a cancellation reason — it lands in the refund row
 *  and in the notification sent to the buyer. */
export function assertValidCancellationReason(reason: unknown): asserts reason is string {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new ValidationError('cancellation reason is required');
  }
  if (reason.trim().length > MAX_CANCELLATION_REASON_LENGTH) {
    throw new ValidationError(`cancellation reason must be at most ${MAX_CANCELLATION_REASON_LENGTH} characters`);
  }
}
