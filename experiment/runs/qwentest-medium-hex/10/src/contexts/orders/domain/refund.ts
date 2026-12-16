import { ConflictError, ValidationError } from '../../../shared/errors';
import { Order, orderTotal } from './order';

export interface RefundItemRequest {
  productId: string;
  quantity: number;
}

export function parseRefundItems(input: unknown): RefundItemRequest[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ValidationError('items must be a non-empty array');
  }
  const seen = new Set<string>();
  return input.map((raw) => {
    if (typeof raw !== 'object' || raw === null) {
      throw new ValidationError('each item must be an object');
    }
    const { productId, quantity } = raw as { productId?: unknown; quantity?: unknown };
    if (typeof productId !== 'string' || productId.length === 0) {
      throw new ValidationError('item productId is required');
    }
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError('item quantity must be a positive integer');
    }
    if (seen.has(productId)) {
      throw new ValidationError('duplicate productId in refund items');
    }
    seen.add(productId);
    return { productId, quantity };
  });
}

export function parseRefundReason(input: unknown): string {
  if (input === undefined || input === null) {
    return '';
  }
  if (typeof input !== 'string') {
    throw new ValidationError('reason must be a string');
  }
  return input.trim();
}

export function assertRefundableQuantities(order: Order, items: RefundItemRequest[]): void {
  for (const request of items) {
    const item = order.items.find((i) => i.productId === request.productId);
    if (!item) {
      throw new ValidationError(`product ${request.productId} is not in the order`);
    }
    const refundable = item.quantity - item.refundedQuantity;
    if (request.quantity > refundable) {
      throw new ConflictError(
        `only ${refundable} of product ${request.productId} can still be refunded`,
      );
    }
  }
}

/** Proportional share of the order discount: returned base value scaled by total/base. */
export function itemRefundAmount(order: Order, items: RefundItemRequest[]): number {
  const baseTotal = orderTotal(order.items);
  if (baseTotal === 0) {
    return 0;
  }
  const returnedBase = items.reduce((sum, request) => {
    const item = order.items.find((i) => i.productId === request.productId);
    return sum + (item ? item.priceKopecks * request.quantity : 0);
  }, 0);
  return Math.floor((returnedBase * order.totalKopecks) / baseTotal);
}
