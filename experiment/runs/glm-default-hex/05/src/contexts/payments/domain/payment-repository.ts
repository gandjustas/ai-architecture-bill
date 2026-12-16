import { Payment } from './payment';

/** Port: persistence of payments. Implementation lives in infrastructure. */
export interface PaymentRepository {
  /** Inserts or updates a payment (status transitions are persisted). */
  save(payment: Payment): Promise<void>;
  findById(paymentId: string): Promise<Payment | null>;
  /** The successful payment for the order, if any (the source for refunds). */
  findSucceededByOrder(orderId: string): Promise<Payment | null>;
  /** Idempotency guard: an order must never be charged twice. */
  hasSucceededForOrder(orderId: string): Promise<boolean>;
  /** Staff views: payments, paginated. */
  listAll(limit: number, offset: number): Promise<Payment[]>;
  listByUser(userId: string, limit: number, offset: number): Promise<Payment[]>;
  listByOrder(orderId: string, limit: number, offset: number): Promise<Payment[]>;
}
