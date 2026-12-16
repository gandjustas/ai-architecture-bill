import type { Page } from '../../shared/domain/Page';
import type { Payment } from './Payment';

export interface PaymentFilter {
  readonly orderId?: string;
  readonly customerId?: string;
  /** Только платежи по заказам этого региона доставки. */
  readonly orderRegion?: string;
}

/**
 * Порт хранилища платежей. Реализация — в infrastructure.
 * У заказа может быть несколько успешных платежей (оплата частями); от переплаты защищает
 * проверка остатка под блокировкой заказа, а не ограничение хранилища.
 */
export interface PaymentRepository {
  add(payment: Payment): Promise<void>;
  update(payment: Payment): Promise<void>;
  findById(paymentId: string): Promise<Payment | null>;
  /** Загружает платёж с блокировкой до конца текущей транзакции. */
  lockById(paymentId: string): Promise<Payment | null>;
  findByOrderId(orderId: string): Promise<Payment[]>;
  /** Новые сначала. */
  list(filter: PaymentFilter, page: Page): Promise<Payment[]>;
}
