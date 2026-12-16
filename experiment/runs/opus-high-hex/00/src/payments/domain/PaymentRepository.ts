import type { Payment } from './Payment';

/** Порт хранилища платежей. Реализация — в infrastructure. */
export interface PaymentRepository {
  /** Бросает OrderAlreadyPaidError, если по заказу уже есть успешный платёж. */
  add(payment: Payment): Promise<void>;
  findByOrderId(orderId: string): Promise<Payment[]>;
}
