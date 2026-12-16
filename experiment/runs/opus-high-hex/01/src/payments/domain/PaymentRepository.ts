import type { Payment } from './Payment';

/** Порт хранилища платежей. Реализация — в infrastructure. */
export interface PaymentRepository {
  /** add/update бросают OrderAlreadyPaidError, если по заказу уже есть успешный платёж. */
  add(payment: Payment): Promise<void>;
  update(payment: Payment): Promise<void>;
  findById(paymentId: string): Promise<Payment | null>;
  /** Загружает платёж с блокировкой до конца текущей транзакции. */
  lockById(paymentId: string): Promise<Payment | null>;
  findByOrderId(orderId: string): Promise<Payment[]>;
}
