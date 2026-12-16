import { Database } from '../../../infrastructure/db';
import { Refund } from '../domain/refund';
import { RefundRepository } from '../application/ports';

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: Database) {}

  async create(refund: Refund): Promise<void> {
    await this.db.query(
      'INSERT INTO refunds (id, payment_id, amount_kopecks, currency, status, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [refund.id, refund.paymentId, refund.amountKopecks, refund.currency, refund.status, refund.createdAt],
    );
  }
}
