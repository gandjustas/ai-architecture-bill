/**
 * Публичный контракт контекста orders: API для контекста payments и публикуемые события.
 */
import { IntegrationEvent } from '../../shared/application/events';

export interface PayableOrder {
  orderId: string;
  customerId: string;
  amountKopecks: number;
  awaitingPayment: boolean;
}

export interface OrdersPaymentApi {
  /**
   * Возвращает сведения о заказе для оплаты и блокирует заказ до конца
   * транзакции вызывающего (чтобы оплата и отмена не прошли одновременно).
   */
  getOrderForPayment(orderId: string): Promise<PayableOrder | null>;
}

export const ORDER_PLACED = 'orders.OrderPlaced';
export const ORDER_CANCELLED = 'orders.OrderCancelled';
export const ORDER_PAID = 'orders.OrderPaid';

export type OrderPlacedEvent = IntegrationEvent<
  typeof ORDER_PLACED,
  { orderId: string; customerId: string; totalKopecks: number; items: { productId: string; quantity: number }[] }
>;

export type OrderCancelledEvent = IntegrationEvent<
  typeof ORDER_CANCELLED,
  { orderId: string; customerId: string; items: { productId: string; quantity: number }[] }
>;

export type OrderPaidEvent = IntegrationEvent<
  typeof ORDER_PAID,
  { orderId: string; customerId: string; paymentId: string; totalKopecks: number }
>;
