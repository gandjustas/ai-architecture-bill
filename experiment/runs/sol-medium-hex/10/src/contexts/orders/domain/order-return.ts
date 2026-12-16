import { AppError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/money.js';
import { integerInRange, MAX_QUANTITY, uuid } from '../../../shared/values.js';
import type { CartItem, Order } from './order.js';

export interface ReturnPayment {
  paymentId: string;
  amountMinor: number;
  refundReference: string | null;
}

export interface OrderReturn {
  id: string;
  items: CartItem[];
  amountMinor: number;
  reason: string;
  currency: Currency;
  payments: ReturnPayment[];
  completed: boolean;
}

export function parseReturnItems(input: unknown): CartItem[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new AppError('INVALID_INPUT', 'Provide at least one return item');
  }
  const quantities = new Map<string, number>();
  for (const value of input) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new AppError('INVALID_INPUT', 'Provide a productId and quantity for each return item');
    }
    const { productId, quantity } = value as Record<string, unknown>;
    const id = uuid(productId);
    const count = integerInRange(quantity, MAX_QUANTITY, 'quantity');
    if (count === 0 || quantities.has(id)) {
      throw new AppError('INVALID_INPUT', 'Return items require distinct products and positive quantities');
    }
    quantities.set(id, count);
  }
  return [...quantities.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([productId, quantity]) => ({ productId, quantity }));
}

export function parseReturnReason(input: unknown): string {
  if (input === undefined) {
    return 'Возврат позиций заказа';
  }
  const reason = typeof input === 'string' ? input.trim() : '';
  if (!reason || reason.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Provide a non-empty return reason');
  }
  return reason;
}

function returnedQuantities(order: Order): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const record of order.returns) {
    if (record.completed) {
      for (const { productId, quantity } of record.items) {
        quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
      }
    }
  }
  return quantities;
}

export function unreturnedItems(order: Order): CartItem[] {
  const returned = returnedQuantities(order);
  return order.items.map(({ productId, quantity }) => ({
    productId,
    quantity: quantity - (returned.get(productId) ?? 0),
  })).filter(item => item.quantity > 0);
}

function returnAmountMinor(order: Order, items: readonly CartItem[]): number {
  const requested = new Map(items.map(item => [item.productId, item.quantity]));
  const returned = returnedQuantities(order);
  const subtotal = BigInt(order.subtotalMinor || 1);
  const net = BigInt(order.totalMinor);
  const sortedItems = [...order.items].sort((a, b) => a.productId.localeCompare(b.productId));
  let grossOffset = 0n;
  let amount = 0n;
  for (const item of sortedItems) {
    const count = requested.get(item.productId) ?? 0;
    const previous = returned.get(item.productId) ?? 0;
    const price = BigInt(item.unitPriceMinor);
    if (previous + count > item.quantity) {
      throw new AppError('CONFLICT', 'Return quantity exceeds the remaining order quantity');
    }
    if (count > 0) {
      // Prefix differences share the rounding remainder across the original units exactly once.
      const start = grossOffset + price * BigInt(previous);
      const end = start + price * BigInt(count);
      amount += end * net / subtotal - start * net / subtotal;
      requested.delete(item.productId);
    }
    grossOffset += price * BigInt(item.quantity);
  }
  if (requested.size > 0) {
    throw new AppError('INVALID_INPUT', 'A return item does not belong to this order');
  }
  return Number(amount);
}

export function planReturn(order: Order, id: string, items: CartItem[], reason: string): OrderReturn {
  if (order.status === 'cancelling' || order.status === 'cancelled') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
  const amountMinor = returnAmountMinor(order, items);
  let remaining = amountMinor;
  const payments: ReturnPayment[] = [];
  for (const payment of order.payments) {
    const share = Math.min(remaining, payment.amountMinor - payment.refundedMinor);
    if (share > 0) {
      payments.push({ paymentId: payment.id, amountMinor: share, refundReference: null });
      remaining -= share;
    }
  }
  if (remaining > 0) {
    throw new AppError('CONFLICT', 'Return amount exceeds the remaining paid amount');
  }
  return { id, items, amountMinor, currency: order.currency, reason, payments, completed: false };
}
