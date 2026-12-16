import { Pool } from 'pg';
import { Refund, RefundStatus } from '../../domain/payments/refund';
import { PaymentMethod } from '../../domain/payments/payment';
import { RefundRepository } from '../../domain/payments/refundRepository';

interface RefundRow {
  id: string;
  order_id: string;
  payment_id: string;
  method: PaymentMethod;
  amount_kopecks: string | number;
  status: RefundStatus;
  transaction_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function toRefund(row: RefundRow): Refund {
  return {
    id: row.id,
    orderId: row.order_id,
    paymentId: row.payment_id,
    method: row.method,
    amountKopecks: Number(row.amount_kopecks),
    status: row.status,
    transactionId: row.transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresRefundRepository implements RefundRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<Refund | null> {
    const { rows } = await this.pool.query<RefundRow>(
      'SELECT id, order_id, payment_id, method, amount_kopecks, status, transaction_id, created_at, updated_at FROM refunds WHERE id = $1',
      [id],
    );
    return rows[0] ? toRefund(rows[0]) : null;
  }

  async findByPaymentId(paymentId: string): Promise<Refund[]> {
    const { rows } = await this.pool.query<RefundRow>(
      'SELECT id, order_id, payment_id, method, amount_kopecks, status, transaction_id, created_at, updated_at FROM refunds WHERE payment_id = $1 ORDER BY created_at ASC',
      [paymentId],
    );
    return rows.map(toRefund);
  }

  async save(refund: Refund): Promise<Refund> {
    const { rows } = await this.pool.query<RefundRow>(
      `INSERT INTO refunds (id, order_id, payment_id, method, amount_kopecks, status, transaction_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         transaction_id = EXCLUDED.transaction_id,
         updated_at = EXCLUDED.updated_at
       RETURNING id, order_id, payment_id, method, amount_kopecks, status, transaction_id, created_at, updated_at`,
      [refund.id, refund.orderId, refund.paymentId, refund.method, refund.amountKopecks, refund.status, refund.transactionId, refund.createdAt, refund.updatedAt],
    );
    return toRefund(rows[0]!);
  }
}
