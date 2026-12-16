import type { PaymentPort } from '../payments/contract';
import type { Currency } from '../shared/currency';
import type { CartItem, Order } from './domain';
import type { OrderReturn } from './returns';

export type OrderScope = { customerId: string } | { region: string };

export interface OrdersRepository {
  lockCart(customerId: string): Promise<void>;
  /** Returns items in ascending product ID order so concurrent transactions lock stock consistently. */
  listCart(customerId: string): Promise<CartItem[]>;
  setCartItem(customerId: string, productId: string, quantity: number): Promise<void>;
  clearCart(customerId: string): Promise<void>;
  insert(order: Order): Promise<void>;
  list(scope: OrderScope): Promise<Order[]>;
  listIdsByRegion(region: string): Promise<string[]>;
  /** Returns order items in ascending product ID order. Locking requires a transaction. */
  find(id: string, scope: OrderScope, lock: boolean): Promise<Order | null>;
  updateStatus(order: Pick<Order, 'id' | 'status' | 'paidMinorUnits' | 'returnedMinorUnits'>): Promise<void>;
  insertReturn(orderReturn: OrderReturn): Promise<void>;
  markAssemblyStarted(id: string): Promise<void>;
}

export type ProductDetails = { id: string; name: string; priceMinorUnits: number; currency: Currency; stock: number };

export interface InventoryPort {
  product(id: string): Promise<ProductDetails | null>;
  products(ids: string[]): Promise<ProductDetails[]>;
  reserve(id: string, quantity: number): Promise<ProductDetails>;
  release(id: string, quantity: number): Promise<void>;
}

export type CancellationNotice = { orderId: string; customerId: string; refunded: boolean; reason: string };

export interface OrderNotifications {
  sendCancellation(notice: CancellationNotice): Promise<void>;
}

export type OrderTransaction = {
  orders: OrdersRepository;
  inventory: InventoryPort;
  payments: PaymentPort;
  notifications: OrderNotifications;
};

export interface OrderUnitOfWork {
  run<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T>;
}
