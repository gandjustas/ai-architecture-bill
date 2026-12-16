import { Pool } from 'pg';
import { Payment, PaymentStatus } from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string | number;
  status: PaymentStatus;
  transaction_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function toPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: Number(row.amount_kopecks),
    status: row.status,
    transactionId: row.transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async findByOrderId(orderId: string): Promise<Payment | null> {
    const { rows } = await this.pool.query<PaymentRow>(
      'SELECT id, order_id, amount_kopecks, status, transaction_id, created_at, updated_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1',
      [orderId],
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async save(payment: Payment): Promise<Payment> {
    const { rows } = await this.pool.query<PaymentRow>(
      `INSERT INTO payments (id, order_id, amount_kopecks, status, transaction_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         transaction_id = EXCLUDED.transaction_id,
         updated_at = EXCLUDED.updated_at
       RETURNING id, order_id, amount_kopecks, status, transaction_id, created_at, updated_at`,
      [payment.id, payment.orderId, payment.amountKopecks, payment.status, payment.transactionId, payment.createdAt, payment.updatedAt],
    );
    return toPayment(rows[0]!);
  }
}
