import type { Payment } from './Payment';

export interface PaymentRepository {
  add(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}
