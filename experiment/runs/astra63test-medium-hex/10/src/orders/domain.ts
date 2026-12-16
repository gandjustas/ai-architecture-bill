import { check, regionName } from "../shared.js";
import type { Currency, Money } from "../money.js";
import type { Payment, PaymentMethod } from "../payments/ports.js";
import { available, type ItemReturn } from "./returns.js";
const minimumPayment: Readonly<Record<Currency, number>> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};
export type CartItem = { productId: number; quantity: number };
export type DeliveryAddress = { region: string; [key: string]: unknown };
export function deliveryAddress(value: unknown): DeliveryAddress {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "region" in value,
  );
  return { ...value, region: regionName(value.region) };
}
export type Line = CartItem & {
  name: string;
  priceKopecks: number;
  currency: Currency;
};
export type Order = {
  id: number;
  buyerId: number;
  deliveryAddress: DeliveryAddress | null;
  deliveryRegion: string | null;
  assemblyStarted: boolean;
  cancellationReason: string | null;
  status: "pending" | "paid" | "cancelled" | "delivered";
  payments: Payment[];
  returns: ItemReturn[];
  items: Line[];
  subtotalKopecks: number;
  discountKopecks: number;
  promoCode: string | null;
  totalKopecks: number;
  currency: Currency;
};
export function paidAmount(order: Order) {
  return order.payments.reduce((sum, p) => sum + available(p), 0);
}
function captured(order: Order) {
  return order.payments.reduce((sum, p) => sum + p.amountKopecks, 0);
}
export function orderDetails(order: Order) {
  const paidKopecks = paidAmount(order);
  const single = order.payments.length === 1 ? order.payments[0] : null;
  return {
    ...order,
    paidKopecks,
    refundedKopecks: captured(order) - paidKopecks,
    remainingKopecks:
      order.status === "cancelled" ? 0 : order.totalKopecks - captured(order),
    paymentMethod: single?.method ?? null,
    refund: single?.refund ?? null,
  };
}
function pricing(subtotalKopecks: number, currency: Currency, code: unknown) {
  check(code == null || typeof code === "string");
  const promoCode = code === "SALE20" ? code : null;
  const volumeRate = currency === "RUB" && subtotalKopecks > 500_000 ? 10 : 0;
  const rate = Math.max(volumeRate, promoCode ? 20 : 0);
  // Round once to the nearest minor unit without losing precision on large orders.
  const rounded = Number((BigInt(subtotalKopecks) * BigInt(rate) + 50n) / 100n);
  const discountKopecks = Math.min(rounded, Math.floor(subtotalKopecks / 2));
  return {
    subtotalKopecks,
    discountKopecks,
    promoCode,
    totalKopecks: subtotalKopecks - discountKopecks,
  };
}
export function place(
  buyerId: number,
  items: Line[],
  address: DeliveryAddress,
  promoCode?: unknown,
): Omit<Order, "id"> {
  check(items.length, "empty_cart");
  const currency = items[0].currency;
  check(
    items.every((item) => item.currency === currency),
    "mixed_currencies",
  );
  const subtotalKopecks = items.reduce(
    (sum, item) => sum + item.quantity * item.priceKopecks,
    0,
  );
  check(Number.isSafeInteger(subtotalKopecks), "total_too_large");
  return {
    buyerId,
    deliveryAddress: address,
    deliveryRegion: address.region,
    items,
    ...pricing(subtotalKopecks, currency, promoCode),
    currency,
    status: "pending",
    assemblyStarted: false,
    cancellationReason: null,
    payments: [],
    returns: [],
  };
}
export function preparePayment(
  order: Order | undefined,
  buyerId: number,
  requested: unknown,
) {
  check(order && order.buyerId === buyerId, "order_not_found");
  check(order.status === "pending", "order_closed");
  check(
    order.totalKopecks >= minimumPayment[order.currency],
    "order_below_minimum",
  );
  const remaining = order.totalKopecks - captured(order);
  const amountKopecks = requested === undefined ? remaining : requested;
  check(
    typeof amountKopecks === "number" &&
      Number.isSafeInteger(amountKopecks) &&
      amountKopecks > 0,
  );
  check(amountKopecks <= remaining, "overpayment");
  const amount: Money = { amountKopecks, currency: order.currency };
  // Preserve the original gateway reference for the first payment.
  const id =
    order.payments.length === 0
      ? String(order.id)
      : order.id + "-" + (order.payments.length + 1);
  return { order, id, amount };
}
export function recordPayment(
  prepared: ReturnType<typeof preparePayment>,
  method: PaymentMethod,
) {
  const { order, id, amount } = prepared;
  order.payments.push({ id, method, ...amount, refund: null });
  if (captured(order) === order.totalKopecks) order.status = "paid";
}
function checkBeforeAssembly(order: Order) {
  check(order.status === "pending" || order.status === "paid", "order_closed");
  check(!order.assemblyStarted, "assembly_started");
}
export function startAssembly(order: Order | undefined): Order {
  check(order, "order_not_found");
  checkBeforeAssembly(order);
  return { ...order, assemblyStarted: true };
}
export function cancelOrder(
  order: Order | undefined,
  reason: unknown,
): Order & { cancellationReason: string } {
  check(order, "order_not_found");
  checkBeforeAssembly(order);
  check(
    typeof reason === "string" &&
      reason.trim().length > 0 &&
      !reason.includes("\0"),
  );
  check(
    order.payments.every((p) => p.method !== null),
    "payment_method_unknown",
  );
  return { ...order, status: "cancelled", cancellationReason: reason.trim() };
}
export function deliver(order: Order | undefined): Order {
  check(order, "order_not_found");
  check(order.status === "paid", "order_not_paid");
  return { ...order, status: "delivered" };
}
