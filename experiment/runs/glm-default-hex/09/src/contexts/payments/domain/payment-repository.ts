import { MinorUnits } from '../../../../shared/domain/money';
import { Payment } from './payment';

/** Regional staff view filter (support/admin). The region is required. */
export interface StaffPaymentFilter {
  region: string;
  orderId?: string;
  userId?: string;
}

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
  /** Regional staff view: payments for orders of the region, with optional filters. */
  listForStaff(filter: StaffPaymentFilter, limit: number, offset: number): Promise<Payment[]>;
  /** Own payments (buyers; also staff acting as buyers). */
  listByUser(userId: string, limit: number, offset: number): Promise<Payment[]>;
}
