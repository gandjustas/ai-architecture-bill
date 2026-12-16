import { AppError } from '../shared/errors';
import { validateQuantity, type CartItem, type Order, type OrderItem } from './domain';

export type ReturnedItem = CartItem & { amountMinorUnits: number };
export type OrderReturn = {
  id: string;
  orderId: string;
  items: ReturnedItem[];
  amountMinorUnits: number;
  reason: string;
  createdAt: Date;
};

export function planItemReturn(current: Order, requestedItems: CartItem[]) {
  if (current.status === 'cancelled') throw new AppError('ORDER_STATE', 'Cannot return items from a cancelled order');
  if (requestedItems.length === 0) throw new AppError('INVALID_INPUT', 'Select at least one item to return');

  const requested = new Map<string, number>();
  for (const { productId, quantity } of requestedItems) {
    validateQuantity(quantity);
    if (quantity === 0 || requested.has(productId)) {
      throw new AppError('INVALID_INPUT', 'Each returned product must be listed once with a positive quantity');
    }
    requested.set(productId, quantity);
  }

  const subtotal = BigInt(current.subtotalMinorUnits);
  const discount = BigInt(current.discountMinorUnits);
  const discountAt = (gross: bigint) => subtotal === 0n ? 0n : gross * discount / subtotal;
  const returned: ReturnedItem[] = [];
  const items: OrderItem[] = [];
  let grossBeforeItem = 0n;
  let amountMinorUnits = 0;

  // Allocate the order discount cumulatively in product ID order so rounded shares add up exactly.
  for (const item of current.items) {
    const quantity = requested.get(item.productId) ?? 0;
    const unitPrice = BigInt(item.unitPriceMinorUnits);
    if (quantity > item.quantity - item.returnedQuantity) {
      throw new AppError('RETURN_QUANTITY_EXCEEDED', 'Return quantity exceeds the remaining quantity for an item');
    }
    if (quantity > 0) {
      const start = grossBeforeItem + unitPrice * BigInt(item.returnedQuantity);
      const gross = unitPrice * BigInt(quantity);
      const itemAmount = Number(gross - (discountAt(start + gross) - discountAt(start)));
      returned.push({ productId: item.productId, quantity, amountMinorUnits: itemAmount });
      amountMinorUnits += itemAmount;
    }
    items.push({ ...item, returnedQuantity: item.returnedQuantity + quantity });
    grossBeforeItem += unitPrice * BigInt(item.quantity);
  }

  if (returned.length !== requested.size) {
    throw new AppError('INVALID_INPUT', 'A returned product is not part of this order');
  }
  if (amountMinorUnits > current.paidMinorUnits) {
    throw new AppError('REFUND_EXCEEDS_PAID', 'Refund exceeds the remaining paid amount');
  }
  const order: Order = {
    ...current,
    items,
    paidMinorUnits: current.paidMinorUnits - amountMinorUnits,
    returnedMinorUnits: current.returnedMinorUnits + amountMinorUnits,
  };
  return { order, returned, amountMinorUnits };
}
