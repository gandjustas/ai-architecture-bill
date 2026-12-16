import { ConflictError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';
import { Database, isUniqueViolation } from '../../shared/infrastructure/database';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentStatus } from '../domain/payment';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  amount_kopecks: string; // BIGINT
  status: PaymentStatus;
  card_last4: string;
  provider_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async save(payment: Payment): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO payments.payments
           (id, order_id, customer_id, amount_kopecks, status, card_last4, provider_transaction_id, failure_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          payment.id,
          payment.orderId,
          payment.customerId,
          payment.amount.kopecks,
          payment.status,
          payment.cardLast4,
          payment.providerTransactionId,
          payment.failureReason,
          payment.createdAt,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('Заказ уже оплачен', 'ORDER_ALREADY_PAID');
      }
      throw error;
    }
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      'SELECT * FROM payments.payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map((row) =>
      Payment.restore({
        id: row.id,
        orderId: row.order_id,
        customerId: row.customer_id,
        amount: Money.ofKopecks(Number(row.amount_kopecks)),
        status: row.status,
        cardLast4: row.card_last4,
        providerTransactionId: row.provider_transaction_id,
        failureReason: row.failure_reason,
        createdAt: row.created_at,
      }),
    );
  }
}
