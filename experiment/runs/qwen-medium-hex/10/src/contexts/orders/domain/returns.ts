import { ConflictError, ValidationError } from '../../../shared/domain/errors';
import { Order } from './order';

export interface ReturnItem {
  productId: string;
  quantity: number;
}

/**
 * Discounted value of the first `quantity` units of a line, rounded down.
 * Refunding the difference between cumulative values keeps repeated partial
 * returns consistent: returning all units yields exactly the discounted line total.
 */
function discountedValue(order: Order, priceKopecks: number, quantity: number): number {
  if (order.subtotalKopecks === 0) {
    return 0;
  }
  return Math.floor((priceKopecks * quantity * order.totalKopecks) / order.subtotalKopecks);
}

export function calculateReturnRefund(
  order: Order,
  requested: ReturnItem[],
  alreadyReturned: ReturnItem[]
): number {
  if (requested.length === 0) {
    throw new ValidationError('Return items must not be empty');
  }
  const returnedByProduct = new Map(alreadyReturned.map((item) => [item.productId, item.quantity]));
  const requestedByProduct = new Map<string, number>();
  for (const item of requested) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    requestedByProduct.set(item.productId, (requestedByProduct.get(item.productId) ?? 0) + item.quantity);
  }

  let refundKopecks = 0;
  for (const [productId, quantity] of requestedByProduct) {
    const orderItem = order.items.find((item) => item.productId === productId);
    if (!orderItem) {
      throw new ValidationError(`Product ${productId} is not in the order`);
    }
    const returned = returnedByProduct.get(productId) ?? 0;
    if (returned + quantity > orderItem.quantity) {
      throw new ConflictError(
        `Cannot return ${quantity} of "${orderItem.productName}": only ${orderItem.quantity - returned} left`
      );
    }
    refundKopecks +=
      discountedValue(order, orderItem.priceKopecks, returned + quantity) -
      discountedValue(order, orderItem.priceKopecks, returned);
  }
  return refundKopecks;
}
