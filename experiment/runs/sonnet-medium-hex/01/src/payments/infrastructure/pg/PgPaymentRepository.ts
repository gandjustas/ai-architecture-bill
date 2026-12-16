import { Database } from '../../../shared/infrastructure/pg/Database';
import { PaymentRepository } from '../../application/ports/ports';
import { Payment } from '../../domain/Payment';

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async insert(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, user_id, amount_kopecks, method, status, payer_ref,
                             transaction_id, failure_reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [p.id, p.orderId, p.userId, p.amountKopecks, p.method, p.status, p.payerRef,
       p.transactionId, p.failureReason, p.createdAt]);
  }

  async hasSucceededForOrder(orderId: string): Promise<boolean> {
    const rows = await this.db.query(
      `SELECT 1 FROM payments WHERE order_id = $1 AND status = 'succeeded' LIMIT 1`, [orderId]);
    return rows.length > 0;
  }
}
