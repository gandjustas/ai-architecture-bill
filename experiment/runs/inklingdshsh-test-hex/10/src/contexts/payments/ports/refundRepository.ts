import type { Refund, RefundStatus, RefundItem } from '../domain/refund.js';
import type { PaymentMethod } from '../domain/payment.js';
import type { Currency } from '../../../shared/currency.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for refunds. */
export interface RefundsRepository {
  create(
    input: {
      orderId: string;
      paymentId: string;
      method: PaymentMethod;
      amountKopecks: number;
      currency: Currency;
      status?: RefundStatus;
      providerRef?: string | null;
      reason?: string | null;
      /** Items returned to stock by this refund operation (null for legacy rows). */
      items?: RefundItem[] | null;
    },
    exec?: TransactionHandle,
  ): Promise<Refund>;
  findByOrderId(orderId: string, exec?: TransactionHandle): Promise<Refund[]>;
}
