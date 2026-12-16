import { PgDatabase, isUniqueViolation } from '../../infrastructure/db/pg-database';
import { conflictError } from '../../shared/kernel/errors';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentStatus } from '../domain/payment';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: number;
  status: PaymentStatus;
  card_last4: string;
  decline_reason: string | null;
  created_at: Date;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: PgDatabase) {}

  async add(payment: Payment): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO payments (id, order_id, amount_kopecks, status, card_last4, decline_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          payment.id,
          payment.orderId,
          payment.amountKopecks,
          payment.status,
          payment.cardLast4,
          payment.declineReason,
          payment.createdAt,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'payments_one_approved_per_order')) {
        throw conflictError('already_paid', 'This order already has an approved payment');
      }
      throw error;
    }
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map((row) =>
      Payment.record({
        id: row.id,
        orderId: row.order_id,
        amountKopecks: row.amount_kopecks,
        status: row.status,
        cardLast4: row.card_last4,
        declineReason: row.decline_reason,
        createdAt: row.created_at,
      }),
    );
  }
}
