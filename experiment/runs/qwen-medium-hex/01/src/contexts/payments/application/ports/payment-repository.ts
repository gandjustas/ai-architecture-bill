import { Payment } from '../../domain/payment';

export interface PaymentRepository {
  add(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}
