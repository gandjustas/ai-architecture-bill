import { Refund } from './refund';

/** Port: persistence of refunds. Implementation lives in infrastructure. */
export interface RefundRepository {
  /**
   * Inserts a new refund or updates an existing one (status transitions).
   * The unique constraint on payment_id guarantees one refund attempt per
   * payment; a violation is surfaced as a ConflictError.
   */
  save(refund: Refund): Promise<void>;
  findByPaymentId(paymentId: string): Promise<Refund | null>;
}
