import type { Money } from '../../../shared/money.js';
import type { CartItem, Order, OrderItem, OrderPaymentRecord, PaymentMethod } from '../domain/order.js';
import type { OrderReturn } from '../domain/order-return.js';

export interface CartReader {
  getItems(buyerId: string): Promise<CartItem[]>;
}

export interface CartRepository extends CartReader {
  lock(buyerId: string): Promise<void>;
  setItem(buyerId: string, item: CartItem): Promise<void>;
  removeItem(buyerId: string, productId: string): Promise<void>;
  clear(buyerId: string): Promise<void>;
}

export type OrderScope = { buyerId: string } | { region: string };

export interface OrderReader {
  list(scope: OrderScope): Promise<Order[]>;
  find(id: string, scope: OrderScope): Promise<Order | undefined>;
}

export interface RecordedOrderPayment extends Money {
  paymentId: string;
  orderId: string;
  method: PaymentMethod;
  paymentReference: string;
  refundReference: string | null;
  refundReason: string | null;
  refundedMinor: number;
  status: 'paid' | 'partially_refunded' | 'refunded';
}

export interface OrderPaymentReader {
  listPayments(region: string): Promise<RecordedOrderPayment[]>;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  lock(id: string, scope: OrderScope): Promise<Order | undefined>;
  saveStatus(order: Order): Promise<void>;
  addPayment(orderId: string, payment: OrderPaymentRecord): Promise<void>;
  saveRefund(orderId: string, paymentId: string, amountMinor: number, reference: string, reason: string): Promise<void>;
  createReturn(orderId: string, record: OrderReturn): Promise<void>;
  saveReturnPayment(orderId: string, returnId: string, paymentId: string, reference: string): Promise<void>;
  completeReturn(orderId: string, returnId: string): Promise<void>;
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
  pay(order: Money & { orderId: string; paymentId: string }, payment: OrderPayment): Promise<string>;
}

export interface OrderRefunds {
  refund(payment: Money & {
    orderId: string;
    paymentId: string;
    method: PaymentMethod;
    paymentReference: string;
    reason: string;
    returnId?: string;
  }): Promise<string>;
}

export interface BuyerNotification {
  orderId: string;
  message: string;
  createdAt: Date;
}

export interface OrderNotificationSender {
  sendCancellation(buyerId: string, notification: BuyerNotification): Promise<void>;
}

export interface OrderNotificationReader {
  listForBuyer(buyerId: string): Promise<BuyerNotification[]>;
}

export interface OrderTransaction {
  carts: CartRepository;
  orders: OrderRepository;
  inventory: OrderInventory;
  notifications: OrderNotificationSender;
}

export interface OrderUnitOfWork {
  run<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T>;
}
