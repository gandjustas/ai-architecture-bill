import { Pool } from 'pg';
import { Currency } from '../../../shared/domain/money';
import { Refund, RefundStatus } from '../domain/refund';
import { RefundRepository } from '../application/ports/refund-repository';

type RefundRow = {
  id: string;
  payment_id: string;
  amount_kopecks: string;
  currency: string;
  reason: string;
  status: string;
  created_at: Date;
};

function toDomain(row: RefundRow): Refund {
  return {
    id: row.id,
    paymentId: row.payment_id,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency as Currency,
    reason: row.reason,
    status: row.status as RefundStatus,
    createdAt: row.created_at,
  };
}

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly pool: Pool) {}

  async add(refund: Refund): Promise<void> {
    await this.pool.query(
      'INSERT INTO refunds (id, payment_id, amount_kopecks, currency, reason, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        refund.id,
        refund.paymentId,
        refund.amountKopecks,
        refund.currency,
        refund.reason,
        refund.status,
        refund.createdAt,
      ]
    );
  }

  async listByPayment(paymentId: string): Promise<Refund[]> {
    const { rows } = await this.pool.query<RefundRow>(
      'SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at DESC',
      [paymentId]
    );
    return rows.map(toDomain);
  }
}
