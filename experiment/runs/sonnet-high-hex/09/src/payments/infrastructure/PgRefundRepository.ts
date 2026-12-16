import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { RefundRepository } from '../application/ports';
import { Refund } from '../domain/Refund';

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(refund: Refund): Promise<void> {
    await this.db.query(
      `INSERT INTO refunds (id, payment_id, order_id, customer_id, amount_kopecks, currency, method, reason, status,
                            provider_refund_id, failure_reason, created_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, provider_refund_id = EXCLUDED.provider_refund_id,
             failure_reason = EXCLUDED.failure_reason, completed_at = EXCLUDED.completed_at`,
      [
        refund.id,
        refund.paymentId,
        refund.orderId,
        refund.customerId,
        refund.amountKopecks,
        refund.currency,
        refund.method,
        refund.reason,
        refund.status,
        refund.providerRefundId,
        refund.failureReason,
        refund.createdAt,
        refund.completedAt,
      ],
    );
  }
}
