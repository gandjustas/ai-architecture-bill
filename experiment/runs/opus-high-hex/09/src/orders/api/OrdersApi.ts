import type { Currency } from '../../shared/domain/Currency';

/**
 * Опубликованный интерфейс контекста orders для других контекстов.
 */
export type OrderPaymentStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderForPayment {
  readonly orderId: string;
  readonly customerId: string;
  /** Регион доставки заказа; null — у заказа нет адреса. По нему ограничивается доступ к платежам. */
  readonly deliveryRegion: string | null;
  /** Сумма заказа (после скидки) в минимальных единицах валюты заказа. */
  readonly amountMinor: number;
  /** Уже оплачено успешными платежами (заказ можно оплачивать частями). */
  readonly paidMinor: number;
  /** Осталось оплатить. Платёж больше остатка не принимается (переплата запрещена). */
  readonly outstandingMinor: number;
  /** Валюта заказа: оплата и возврат проходят только в ней. */
  readonly currency: Currency;
  readonly status: OrderPaymentStatus;
  /** Минимальная сумма заказа для оплаты в его валюте (бизнес-правило orders: 100 ₽ / 2 $ / 2 €). */
  readonly minimumPaymentMinor: number;
  /** Решение контекста orders: сумма заказа не меньше минимальной. Если false, оплачивать нельзя. */
  readonly meetsMinimumPayment: boolean;
}

export interface OrdersApi {
  /**
   * Возвращает сведения для оплаты и блокирует заказ до конца транзакции
   * вызывающего, чтобы оплата и отмена не прошли одновременно.
   */
  lockOrderForPayment(orderId: string): Promise<OrderForPayment | null>;
}
