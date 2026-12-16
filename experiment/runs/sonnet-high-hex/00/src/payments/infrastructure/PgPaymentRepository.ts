import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentStatus } from '../domain/Payment';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  amount_kopecks: string;
  card_last4: string;
  status: PaymentStatus;
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(payment: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, customer_id, amount_kopecks, card_last4, status,
                             transaction_id, failure_reason, created_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, transaction_id = EXCLUDED.transaction_id,
             failure_reason = EXCLUDED.failure_reason, completed_at = EXCLUDED.completed_at`,
      [
        payment.id,
        payment.orderId,
        payment.customerId,
        payment.amountKopecks,
        payment.cardLast4,
        payment.status,
        payment.transactionId,
        payment.failureReason,
        payment.createdAt,
        payment.completedAt,
      ],
    );
  }

  async findById(id: string): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    const row = rows[0];
    if (!row) return null;
    return Payment.restore({
      id: row.id,
      orderId: row.order_id,
      customerId: row.customer_id,
      amountKopecks: Number(row.amount_kopecks),
      cardLast4: row.card_last4,
      status: row.status,
      transactionId: row.transaction_id,
      failureReason: row.failure_reason,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    });
  }
}
