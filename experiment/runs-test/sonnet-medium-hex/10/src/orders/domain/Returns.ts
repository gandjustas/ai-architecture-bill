import { conflict, validation } from '../../shared/domain/errors';
import { Order } from './Order';

export interface ReturnItem { productId: string; quantity: number }

/**
 * Validates the items a manager wants to return: they must belong to the order and must not exceed
 * what was bought minus what has already been returned. Duplicate lines are merged.
 */
export function parseReturnItems(input: unknown, order: Pick<Order, 'items'>): ReturnItem[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) throw validation('items must be a non-empty array', 'invalid_items');
  const merged = new Map<string, number>();
  for (const raw of input) {
    const productId = (raw as any)?.productId;
    const quantity = (raw as any)?.quantity;
    if (typeof productId !== 'string') throw validation('each item needs a productId', 'invalid_items');
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) throw validation('item quantity must be a positive integer', 'invalid_items');
    merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  }
  const result: ReturnItem[] = [];
  for (const [productId, quantity] of merged) {
    const line = order.items.find((i) => i.productId === productId);
    if (!line) throw validation(`product ${productId} is not part of the order`, 'invalid_items');
    if (quantity > line.quantity - line.returnedQuantity) {
      throw conflict(`only ${line.quantity - line.returnedQuantity} of ${line.name} can still be returned`, 'quantity_exceeds');
    }
    result.push({ productId, quantity });
  }
  return result;
}

/**
 * Money returned for a set of returned units, including the order discount:
 * the cumulative refund is floor(value of returned units * total / subtotal), so returning everything
 * gives back exactly the amount paid, whatever the rounding. The refund of one request is the difference
 * to what has already been refunded.
 */
export function refundAmount(order: Pick<Order, 'items' | 'subtotalCents' | 'totalCents' | 'refundedCents'>, items: ReturnItem[]): number {
  if (order.subtotalCents <= 0) return 0;
  let value = 0n;
  for (const line of order.items) {
    const extra = items.find((i) => i.productId === line.productId)?.quantity ?? 0;
    value += BigInt(line.priceCents) * BigInt(line.returnedQuantity + extra);
  }
  const cumulative = Number((value * BigInt(order.totalCents)) / BigInt(order.subtotalCents));
  return Math.max(0, cumulative - order.refundedCents);
}
