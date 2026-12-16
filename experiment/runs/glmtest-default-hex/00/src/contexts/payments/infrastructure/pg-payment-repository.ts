import { Database } from '../../../shared/infrastructure/database';
import { Payment, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../domain/ports';

interface PaymentRow {
  id: string;
  order_id: string;
  status: string;
  amount_kopecks: string | number;
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

function mapRow(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    status: row.status as PaymentStatus,
    amountKopecks: Number(row.amount_kopecks),
    transactionId: row.transaction_id,
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at),
  };
}

const PAYMENT_COLUMNS =
  'id, order_id, status, amount_kopecks, transaction_id, failure_reason, created_at';

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async save(payment: Payment): Promise<void> {
    await this.db.execute(
      `INSERT INTO payments (id, order_id, status, amount_kopecks, transaction_id, failure_reason, created_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
      [
        payment.id,
        payment.orderId,
        payment.status,
        payment.amountKopecks,
        payment.transactionId,
        payment.failureReason,
        payment.createdAt,
      ],
    );
  }

  /**
   * Returns the most recent payment attempt for the order. Orders may have
   * several attempts (a declined card can be retried).
   */
  async findByOrderId(orderId: string): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE order_id = $1::uuid
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [orderId],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }
}
