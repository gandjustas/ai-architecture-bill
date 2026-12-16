import type { CartItem, Order, OrderItem } from '../domain/order.js';

export interface CartReader {
  getItems(buyerId: string): Promise<CartItem[]>;
}

export interface CartRepository extends CartReader {
  lock(buyerId: string): Promise<void>;
  setItem(buyerId: string, item: CartItem): Promise<void>;
  removeItem(buyerId: string, productId: string): Promise<void>;
  clear(buyerId: string): Promise<void>;
}

export type OrderScope = { buyerId: string } | { all: true };

export interface OrderReader {
  list(scope: OrderScope): Promise<Order[]>;
  find(id: string, scope: OrderScope): Promise<Order | undefined>;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  lock(id: string, buyerId: string): Promise<Order | undefined>;
  saveStatus(order: Order): Promise<void>;
}

export interface CartCatalog {
  requireProduct(id: string): Promise<void>;
}

export interface OrderInventory {
  reserve(items: readonly CartItem[]): Promise<OrderItem[]>;
  release(items: readonly CartItem[]): Promise<void>;
}

export type OrderPayment =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalToken: string };

export interface OrderPayments {
  pay(order: { orderId: string; amountKopecks: number }, payment: OrderPayment): Promise<string>;
}

export interface OrderTransaction {
  carts: CartRepository;
  orders: OrderRepository;
  inventory: OrderInventory;
}

export interface OrderUnitOfWork {
  run<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T>;
}
