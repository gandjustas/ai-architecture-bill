import { Pool } from 'pg';
import { Currency, MinorUnits } from '../../../shared/domain/money';
import { Payment, PaymentMethod, PaymentStatus } from '../../domain/payment';
import { PaymentRepository } from '../../domain/payment-repository';

interface PaymentRow {
  id: string;
  order_id: string;
  user_id: string;
  method: string;
  currency: string;
  amount_minor: string | number;
  status: string;
  card_last4: string | null;
  gateway_transaction_id: string | null;
  gateway_reference: string | null;
  failure_reason: string | null;
  created_at: Date;
}

/** Adapter: PostgreSQL implementation of the PaymentRepository port. */
export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async save(payment: Payment): Promise<void> {
    await this.pool.query(
      `INSERT INTO payments.payments
         (id, order_id, user_id, method, currency, amount_minor, status, card_last4,
          gateway_transaction_id, gateway_reference, failure_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         card_last4 = EXCLUDED.card_last4,
         gateway_transaction_id = EXCLUDED.gateway_transaction_id,
         gateway_reference = EXCLUDED.gateway_reference,
         failure_reason = EXCLUDED.failure_reason`,
      [
        payment.id,
        payment.orderId,
        payment.userId,
        payment.method,
        payment.currency,
        payment.amountMinor,
        payment.status,
        payment.cardLast4,
        payment.gatewayTransactionId,
        payment.gatewayReference,
        payment.failureReason,
        payment.createdAt,
      ],
    );
  }

  async findById(paymentId: string): Promise<Payment | null> {
    const result = await this.pool.query<PaymentRow>(
      `SELECT id, order_id, user_id, method, currency, amount_minor, status, card_last4,
              gateway_transaction_id, gateway_reference, failure_reason, created_at
       FROM payments.payments WHERE id = $1`,
      [paymentId],
    );
    return result.rows.length > 0 ? mapRow(result.rows[0]) : null;
  }

  async listSucceededByOrder(orderId: string): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      `SELECT id, order_id, user_id, method, currency, amount_minor, status, card_last4,
              gateway_transaction_id, gateway_reference, failure_reason, created_at
       FROM payments.payments
       WHERE order_id = $1 AND status = 'succeeded'
       ORDER BY created_at ASC, id`,
      [orderId],
    );
    return result.rows.map(mapRow);
  }

  async sumSucceededMinor(orderId: string): Promise<MinorUnits> {
    const result = await this.pool.query<{ total: string | number }>(
      `SELECT COALESCE(SUM(amount_minor), 0) AS total
       FROM payments.payments WHERE order_id = $1 AND status = 'succeeded'`,
      [orderId],
    );
    return Number(result.rows[0]?.total ?? 0);
  }

  async withOrderPaymentLock<T>(orderId: string, callback: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      // Session-level advisory lock: serializes payment confirmations for one
      // order (the lock key is namespaced by order id). The callback's own
      // queries run on other pool connections; the lock only serializes lock
      // holders, so two concurrent confirmations cannot both pass the
      // remaining-amount check.
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [`payments:${orderId}`]);
      return await callback();
    } finally {
      await client
        .query('SELECT pg_advisory_unlock(hashtext($1))', [`payments:${orderId}`])
        .catch(() => undefined);
      client.release();
    }
  }

  async listAll(limit: number, offset: number): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      `SELECT id, order_id, user_id, method, currency, amount_minor, status, card_last4,
              gateway_transaction_id, gateway_reference, failure_reason, created_at
       FROM payments.payments
       ORDER BY created_at DESC, id LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return result.rows.map(mapRow);
  }

  async listByUser(userId: string, limit: number, offset: number): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      `SELECT id, order_id, user_id, method, currency, amount_minor, status, card_last4,
              gateway_transaction_id, gateway_reference, failure_reason, created_at
       FROM payments.payments
       WHERE user_id = $1
       ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return result.rows.map(mapRow);
  }

  async listByOrder(orderId: string, limit: number, offset: number): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      `SELECT id, order_id, user_id, method, currency, amount_minor, status, card_last4,
              gateway_transaction_id, gateway_reference, failure_reason, created_at
       FROM payments.payments
       WHERE order_id = $1
       ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [orderId, limit, offset],
    );
    return result.rows.map(mapRow);
  }
}

function mapRow(row: PaymentRow): Payment {
  return Payment.rehydrate({
    id: row.id,
    orderId: row.order_id,
    userId: row.user_id,
    method: row.method as PaymentMethod,
    currency: row.currency as Currency,
    amountMinor: Number(row.amount_minor),
    status: row.status as PaymentStatus,
    cardLast4: row.card_last4,
    gatewayTransactionId: row.gateway_transaction_id,
    gatewayReference: row.gateway_reference,
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at),
  });
}
