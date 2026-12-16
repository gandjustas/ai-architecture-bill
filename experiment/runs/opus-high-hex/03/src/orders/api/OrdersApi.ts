import type { Currency } from '../../shared/domain/Currency';

/**
 * Опубликованный интерфейс контекста orders для других контекстов.
 */
export type OrderPaymentStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderForPayment {
  readonly orderId: string;
  readonly customerId: string;
  /** Сумма к оплате в минимальных единицах валюты заказа. */
  readonly amountMinor: number;
  /** Валюта заказа: оплата и возврат проходят только в ней. */
  readonly currency: Currency;
  readonly status: OrderPaymentStatus;
}

export interface OrdersApi {
  /**
   * Возвращает сведения для оплаты и блокирует заказ до конца транзакции
   * вызывающего, чтобы оплата и отмена не прошли одновременно.
   */
  lockOrderForPayment(orderId: string): Promise<OrderForPayment | null>;
}
