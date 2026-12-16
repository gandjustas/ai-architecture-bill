/**
 * Опубликованный интерфейс контекста orders для других контекстов.
 */
export type OrderPaymentStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderForPayment {
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  readonly status: OrderPaymentStatus;
}

export interface OrdersApi {
  /**
   * Возвращает сведения для оплаты и блокирует заказ до конца транзакции
   * вызывающего, чтобы оплата и отмена не прошли одновременно.
   */
  lockOrderForPayment(orderId: string): Promise<OrderForPayment | null>;
}
