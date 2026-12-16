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
export interface OrdersRepository {
  lockCart(buyerId: number): Promise<void>;
  cart(buyerId: number): Promise<CartItem[]>;
  setItem(buyerId: number, item: CartItem): Promise<void>;
  clear(buyerId: number): Promise<void>;
  insert(order: Omit<Order, "id">): Promise<Order>;
  lockOrder(id: number): Promise<Order | undefined>;
  saveStatus(order: Order): Promise<void>;
  list(buyerId?: number): Promise<Order[]>;
  listPayments(): Promise<PaymentSummary[]>;
}
export interface UnitOfWork {
  run<T>(
    operation: (repo: OrdersRepository, inventory: Inventory) => Promise<T>,
  ): Promise<T>;
}
