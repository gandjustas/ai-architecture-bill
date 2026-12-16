import { check } from "../shared.js";
export type CartItem = { productId: number; quantity: number };
export type Line = CartItem & { name: string; priceKopecks: number };
export type Order = {
  id: number;
  buyerId: number;
  status: "pending" | "paid" | "cancelled";
  items: Line[];
  totalKopecks: number;
};
export function place(buyerId: number, items: Line[]): Omit<Order, "id"> {
  check(items.length, "empty_cart");
  const totalKopecks = items.reduce(
    (sum, item) => sum + item.quantity * item.priceKopecks,
    0,
  );
  check(Number.isSafeInteger(totalKopecks), "total_too_large");
  return { buyerId, items, totalKopecks, status: "pending" };
}
export function transition(
  order: Order | undefined,
  buyerId: number,
  status: "paid" | "cancelled",
): Order {
  check(order && order.buyerId === buyerId, "order_not_found");
  check(order.status === "pending", "order_closed");
  return { ...order, status };
}
