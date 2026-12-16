/**
 * Публичный контракт контекста orders: API для контекста payments и публикуемые события.
 * Все суммы — в валюте заказа (MoneyDto: минимальные единицы + код валюты).
 */
import { IntegrationEvent } from '../../shared/application/events';
import { Actor } from '../../shared/domain/actor';
import { MoneyDto } from '../../shared/domain/money';

export interface PayableOrder {
  orderId: string;
  customerId: string;
  /** Сумма к оплате в валюте заказа. */
  amount: MoneyDto;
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
export const ORDER_DELIVERED = 'orders.OrderDelivered';

export type OrderPlacedEvent = IntegrationEvent<
  typeof ORDER_PLACED,
  { orderId: string; customerId: string; total: MoneyDto; items: { productId: string; quantity: number }[] }
>;

/**
 * Заказ отменён. Если он был оплачен, `refund` содержит платёж и сумму возврата
 * (в валюте заказа): контекст payments обязан вернуть деньги. Обработчик выполняется
 * в транзакции отмены, поэтому неудачный возврат отменяет и саму отмену заказа.
 */
export type OrderCancelledEvent = IntegrationEvent<
  typeof ORDER_CANCELLED,
  {
    orderId: string;
    customerId: string;
    items: { productId: string; quantity: number }[];
    refund: { paymentId: string; amount: MoneyDto } | null;
    /** Кто отменил: payments сам проверяет, вправе ли этот субъект инициировать возврат. */
    cancelledBy: Actor;
    /** Причина отмены от того, кто отменял: попадает в возврат и в уведомление покупателю. */
    reason: string;
  }
>;

export const ORDER_ASSEMBLY_STARTED = 'orders.OrderAssemblyStarted';

/** Началась сборка заказа: с этого момента заказ отменить нельзя. */
export type OrderAssemblyStartedEvent = IntegrationEvent<
  typeof ORDER_ASSEMBLY_STARTED,
  { orderId: string; customerId: string }
>;

export type OrderPaidEvent = IntegrationEvent<
  typeof ORDER_PAID,
  { orderId: string; customerId: string; paymentId: string; total: MoneyDto }
>;

export type OrderDeliveredEvent = IntegrationEvent<
  typeof ORDER_DELIVERED,
  { orderId: string; customerId: string }
>;
