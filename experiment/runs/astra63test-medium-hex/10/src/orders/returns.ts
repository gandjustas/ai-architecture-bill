import { check, integer } from "../shared.js";
import type { Money } from "../money.js";
import type { Payment, Refund } from "../payments/ports.js";
import type { Order, CartItem } from "./domain.js";

export type ItemReturn = Money & {
  items: CartItem[];
  reason: string;
  allocations: { paymentId: string; refundId: string; amountKopecks: number }[];
};

// Orders created before item returns stored a single cancellation refund.
export function refundHistory(payment: Payment): Refund[] {
  return payment.refunds ?? (payment.refund ? [payment.refund] : []);
}
export function available(payment: Payment) {
  return refundHistory(payment).reduce(
    (balance, r) => balance - r.amountKopecks,
    payment.amountKopecks,
  );
}
export function refundPlan(order: Order, amount: number) {
  const parts = [];
  for (const payment of order.payments) {
    if (!amount) break;
    const value = Math.min(amount, available(payment));
    if (value <= 0) continue;
    check(payment.method, "payment_method_unknown");
    parts.push({
      payment,
      method: payment.method,
      amount: { amountKopecks: value, currency: payment.currency },
    });
    amount -= value;
  }
  check(amount === 0, "refund_exceeds_paid");
  return parts;
}
function returnedQuantities(order: Order) {
  const counts = new Map<number, number>();
  for (const entry of order.returns)
    for (const { productId, quantity } of entry.items)
      counts.set(productId, (counts.get(productId) ?? 0) + quantity);
  return counts;
}
export function unreturnedItems(order: Order) {
  const counts = returnedQuantities(order);
  return order.items
    .map(({ productId, quantity }) => ({
      productId,
      quantity: quantity - (counts.get(productId) ?? 0),
    }))
    .filter((item) => item.quantity > 0);
}

export function prepareReturn(
  order: Order,
  input: unknown,
  reason: unknown = "Возврат товаров",
): ItemReturn {
  check(order.status !== "cancelled", "order_closed");
  check(typeof reason === "string" && reason.trim() && !reason.includes("\0"));
  check(Array.isArray(input) && input.length > 0);
  const requested = new Map<number, number>();
  for (const item of input) {
    check(item && typeof item === "object");
    const { productId, quantity } = item;
    integer(productId);
    integer(quantity);
    check(!requested.has(productId));
    requested.set(productId, quantity);
  }
  // Fixed cumulative boundaries allocate each rounding cent to one unit.
  // Returning the same units in separate requests gives the same total.
  const subtotal = BigInt(order.subtotalKopecks);
  const boundary = (gross: number) =>
    Number(
      (BigInt(gross) * BigInt(order.totalKopecks) + subtotal / 2n) / subtotal,
    );
  const returned = returnedQuantities(order);
  let offset = 0,
    amountKopecks = 0;
  const items: CartItem[] = [];
  for (const line of order.items) {
    const { productId, priceKopecks } = line;
    const quantity = requested.get(productId);
    if (quantity) {
      const previous = returned.get(productId) ?? 0;
      check(quantity <= line.quantity - previous, "return_quantity_exceeded");
      const start = offset + previous * priceKopecks;
      amountKopecks +=
        boundary(start + quantity * priceKopecks) - boundary(start);
      items.push({ productId, quantity });
    }
    offset += line.quantity * priceKopecks;
  }
  check(items.length === requested.size, "item_not_in_order");
  return {
    items,
    amountKopecks,
    currency: order.currency,
    reason: reason.trim(),
    allocations: [],
  };
}
