import { MinorUnits } from '../../../../shared/domain/money';
import { Refund } from './refund';

export interface RefundRepository {
  /** Inserts a new refund or updates an existing one (status transitions). */
  save(refund: Refund): Promise<void>;
  /** Sum of succeeded refunds made from one payment. */
  sumRefundedMinorByPaymentId(paymentId: string): Promise<MinorUnits>;
  /** Sum of succeeded refunds for the whole order. */
  sumRefundedMinorByOrder(orderId: string): Promise<MinorUnits>;
}
