import type { Payment } from './Payment';

export interface PaymentRepository {
  findById(id: string): Promise<Payment | null>;
  /** Загружает платёж с блокировкой строки до конца текущей транзакции. */
  findByIdForUpdate(id: string): Promise<Payment | null>;
  listByOrder(orderId: string): Promise<Payment[]>;
  save(payment: Payment): Promise<void>;
}
