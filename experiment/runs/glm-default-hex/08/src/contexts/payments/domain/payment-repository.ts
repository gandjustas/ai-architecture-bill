import { MinorUnits } from '../../../../shared/domain/money';
import { Payment } from './payment';

/** Port: persistence of payments. Implementation lives in infrastructure. */
export interface PaymentRepository {
  /** Inserts or updates a payment (status transitions are persisted). */
  save(payment: Payment): Promise<void>;
  findById(paymentId: string): Promise<Payment | null>;
  /** Successful payments of the order, oldest first (the source for refunds). */
  listSucceededByOrder(orderId: string): Promise<Payment[]>;
  /** Sum of the order's successful payments (confirmed so far). */
  sumSucceededMinor(orderId: string): Promise<MinorUnits>;
  /**
   * Runs the callback while holding an exclusive per-order lock, so that
   * payment confirmations for one order are serialized and the confirmed
   * total can never exceed the order total (no overpayment).
   */
  withOrderPaymentLock<T>(orderId: string, callback: () => Promise<T>): Promise<T>;
  /** Staff views: payments, paginated. */
  listAll(limit: number, offset: number): Promise<Payment[]>;
  listByUser(userId: string, limit: number, offset: number): Promise<Payment[]>;
  listByOrder(orderId: string, limit: number, offset: number): Promise<Payment[]>;
}
