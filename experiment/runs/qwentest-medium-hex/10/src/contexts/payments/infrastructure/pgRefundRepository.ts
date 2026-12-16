import { Currency } from '../../../shared/currency';
import { Database } from '../../../infrastructure/db';
import { Refund, RefundStatus } from '../domain/refund';
import { RefundRepository } from '../application/ports';

interface RefundRow {
  id: string;
  payment_id: string;
  amount_kopecks: string;
  currency: Currency;
  reason: string;
  status: RefundStatus;
  created_at: Date;
}

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: Database) {}

  async create(refund: Refund): Promise<void> {
    await this.db.query(
      'INSERT INTO refunds (id, payment_id, amount_kopecks, currency, reason, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        refund.id,
        refund.paymentId,
        refund.amountKopecks,
        refund.currency,
        refund.reason,
        refund.status,
        refund.createdAt,
      ],
    );
  }

  async listByOrder(orderId: string): Promise<Refund[]> {
    const { rows } = await this.db.query<RefundRow>(
      `SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE p.order_id = $1 ORDER BY r.created_at, r.id`,
      [orderId],
    );
    return rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      amountKopecks: Number(row.amount_kopecks),
      currency: row.currency,
      reason: row.reason,
      status: row.status,
      createdAt: row.created_at,
    }));
  }
}
