import { Pool } from 'pg';
import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../../domain/payment-repository';

/** Adapter: PostgreSQL implementation of the PaymentRepository port. */
export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async save(payment: Payment): Promise<void> {
    await this.pool.query(
      `INSERT INTO payments.payments
         (id, order_id, user_id, amount_kopecks, status, card_last4, gateway_transaction_id, failure_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        payment.id,
        payment.orderId,
        payment.userId,
        payment.amountKopecks,
        payment.status,
        payment.cardLast4,
        payment.gatewayTransactionId,
        payment.failureReason,
        payment.createdAt,
      ],
    );
  }

  async hasSucceededForOrder(orderId: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM payments.payments WHERE order_id = $1 AND status = 'succeeded' LIMIT 1",
      [orderId],
    );
    return result.rows.length > 0;
  }
}
