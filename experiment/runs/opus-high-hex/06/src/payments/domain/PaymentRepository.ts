import type { Page } from '../../shared/domain/Page';
import type { Payment } from './Payment';

export interface PaymentFilter {
  readonly orderId?: string;
  readonly customerId?: string;
}

/** Порт хранилища платежей. Реализация — в infrastructure. */
export interface PaymentRepository {
  /** add/update бросают OrderAlreadyPaidError, если по заказу уже есть успешный платёж. */
  add(payment: Payment): Promise<void>;
  update(payment: Payment): Promise<void>;
  findById(paymentId: string): Promise<Payment | null>;
  /** Загружает платёж с блокировкой до конца текущей транзакции. */
  lockById(paymentId: string): Promise<Payment | null>;
  findByOrderId(orderId: string): Promise<Payment[]>;
  /** Новые сначала. */
  list(filter: PaymentFilter, page: Page): Promise<Payment[]>;
}
