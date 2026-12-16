import { check } from "../shared.js";
import type { Currency, Money } from "../money.js";
import type { PaymentMethod, Refund } from "../payments/ports.js";
const minimumPayment: Readonly<Record<Currency, number>> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};
export type CartItem = { productId: number; quantity: number };
export type Line = CartItem & {
  name: string;
  priceKopecks: number;
  currency: Currency;
};
export type Order = {
  id: number;
  buyerId: number;
  status: "pending" | "paid" | "cancelled" | "delivered";
  paymentMethod: PaymentMethod | null;
  refund: Refund | null;
  items: Line[];
  totalKopecks: number;
  currency: Currency;
};
export function total(order: Order): Money {
  return { amountKopecks: order.totalKopecks, currency: order.currency };
}
export function place(buyerId: number, items: Line[]): Omit<Order, "id"> {
  check(items.length, "empty_cart");
  const currency = items[0].currency;
  check(
    items.every((item) => item.currency === currency),
    "mixed_currencies",
  );
  const totalKopecks = items.reduce(
    (sum, item) => sum + item.quantity * item.priceKopecks,
    0,
  );
  check(Number.isSafeInteger(totalKopecks), "total_too_large");
  return {
    buyerId,
    items,
    totalKopecks,
    currency,
    status: "pending",
    paymentMethod: null,
    refund: null,
  };
}
export function transition(
  order: Order | undefined,
  actor: { role: "buyer" | "admin"; id: number },
  status: "paid" | "cancelled",
): Order {
  const canCancelAny = status === "cancelled" && actor.role === "admin";
  check(
    order &&
      (canCancelAny || (actor.role === "buyer" && order.buyerId === actor.id)),
    "order_not_found",
  );
  check(
    order.status === "pending" ||
      (order.status === "paid" && status === "cancelled"),
    "order_closed",
  );
  if (status === "paid")
    check(
      order.totalKopecks >= minimumPayment[order.currency],
      "order_below_minimum",
    );
  if (order.status === "paid")
    check(order.paymentMethod, "payment_method_unknown");
  return { ...order, status };
}
export function deliver(order: Order | undefined): Order {
  check(order, "order_not_found");
  check(order.status === "paid", "order_not_paid");
  return { ...order, status: "delivered" };
}
