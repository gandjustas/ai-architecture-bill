import type { Money } from "../money.js";
import type { Inventory } from "../catalog/ports.js";
import type { CartItem, Order } from "./domain.js";
export type PaymentSummary = Money & {
  paymentId: string;
  paymentMethod: Order["payments"][number]["method"];
  refund: Order["payments"][number]["refund"];
  orderId: number;
  status: "paid" | "refunded";
};
export interface Notifications {
  cancelled(
    buyerId: number,
    orderId: number,
    refund: Money | null,
    reason: string,
  ): Promise<void>;
}
export type OrderScope = { buyerId: number } | { region: string };
export interface OrdersRepository {
  lockCart(buyerId: number): Promise<void>;
  cart(buyerId: number): Promise<CartItem[]>;
  setItem(buyerId: number, item: CartItem): Promise<void>;
  clear(buyerId: number): Promise<void>;
  insert(order: Omit<Order, "id">): Promise<Order>;
  lockOrder(id: number, scope: OrderScope): Promise<Order | undefined>;
  saveStatus(order: Order): Promise<void>;
  list(scope: OrderScope): Promise<Order[]>;
  listPayments(region: string): Promise<PaymentSummary[]>;
}
export interface UnitOfWork {
  run<T>(
    operation: (repo: OrdersRepository, inventory: Inventory) => Promise<T>,
  ): Promise<T>;
}
