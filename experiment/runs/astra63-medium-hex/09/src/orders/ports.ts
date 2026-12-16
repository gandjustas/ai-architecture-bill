import type { Actor } from '../users/api';
import type { Currency } from '../shared';
import type { Inventory } from '../catalog/api';
import type { PaymentChoice, Payments } from '../payments/api';
import type { Item, Draft, Order, DeliveryAddress } from './domain';

export type OrderScope = { buyerId: string } | { deliveryRegion: string };

export interface Orders {
  cart(actor: Actor): Promise<Item[]>;
  change(actor: Actor, item: Item): Promise<void>;
  checkout(actor: Actor, destination: DeliveryAddress, promoCode?: string): Promise<Order>;
  list(actor: Actor): Promise<Order[]>;
  pay(actor: Actor, id: string, choice: PaymentChoice, amount?: number): Promise<Order>;
  cancel(actor: Actor, id: string, reason: string): Promise<Order>;
  startAssembly(actor: Actor, id: string): Promise<Order>;
  deliver(actor: Actor, id: string): Promise<Order>;
}
export interface BuyerNotifications {
  cancelled(buyerId: string, orderId: string, refundedAmount: number, currency: Currency, reason: string): Promise<void>;
}
export interface CartRepository {
  lock(buyer: string): Promise<void>;
  items(buyer: string): Promise<Item[]>;
  set(buyer: string, item: Item): Promise<void>;
  clear(buyer: string): Promise<void>;
}
export interface OrderRepository {
  insert(draft: Draft): Promise<Order>;
  list(scope: OrderScope): Promise<Order[]>;
  lock(id: string, scope: OrderScope): Promise<Order | undefined>;
  update(order: Order): Promise<void>;
}
export interface Scope {
  carts: CartRepository;
  orders: OrderRepository;
  inventory: Inventory;
  payments: Payments;
}
export interface UnitOfWork {
  run<T>(work: (scope: Scope) => Promise<T>): Promise<T>;
}
