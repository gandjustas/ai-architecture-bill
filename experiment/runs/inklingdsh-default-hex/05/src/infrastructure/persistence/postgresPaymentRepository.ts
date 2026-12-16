import { Pool } from 'pg';
import { Payment, PaymentMethod, PaymentStatus } from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { Currency } from '../../domain/shared/currency';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string | number;
  currency: Currency;
  method: PaymentMethod;
  status: PaymentStatus;
  transaction_id: string | null;
  approval_url: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, order_id, amount_kopecks, currency, method, status, transaction_id, approval_url, created_at, updated_at';

function toPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency,
    method: row.method,
    status: row.status,
    transactionId: row.transaction_id,
    approvalUrl: row.approval_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async findByOrderId(orderId: string): Promise<Payment | null> {
    const { rows } = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [orderId],
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async findById(id: string): Promise<Payment | null> {
    const { rows } = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments WHERE id = $1`,
      [id],
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async findAll(): Promise<Payment[]> {
    const { rows } = await this.pool.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments ORDER BY created_at DESC`,
    );
    return rows.map(toPayment);
  }

  async save(payment: Payment): Promise<Payment> {
    const { rows } = await this.pool.query<PaymentRow>(
      `INSERT INTO payments (id, order_id, amount_kopecks, currency, method, status, transaction_id, approval_url, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         currency = EXCLUDED.currency,
         method = EXCLUDED.method,
         status = EXCLUDED.status,
         transaction_id = EXCLUDED.transaction_id,
         approval_url = EXCLUDED.approval_url,
         updated_at = EXCLUDED.updated_at
       RETURNING ${COLUMNS}`,
      [payment.id, payment.orderId, payment.amountKopecks, payment.currency, payment.method, payment.status, payment.transactionId, payment.approvalUrl, payment.createdAt, payment.updatedAt],
    );
    return toPayment(rows[0]!);
  }
}
