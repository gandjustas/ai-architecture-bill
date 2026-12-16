import { Pool } from 'pg';
import { ConflictError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';
import { PaymentMethod } from '../../domain/payment';
import { Refund, RefundStatus } from '../../domain/refund';
import { RefundRepository } from '../../domain/refund-repository';

interface RefundRow {
  id: string;
  payment_id: string;
  order_id: string;
  user_id: string;
  method: string;
  currency: string;
  amount_minor: string | number;
  reason: string;
  status: string;
  gateway_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

/** Adapter: PostgreSQL implementation of the RefundRepository port. */
export class PostgresRefundRepository implements RefundRepository {
  constructor(private readonly pool: Pool) {}

  async save(refund: Refund): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO payments.refunds
           (id, payment_id, order_id, user_id, method, currency, amount_minor, reason, status,
            gateway_transaction_id, failure_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           gateway_transaction_id = EXCLUDED.gateway_transaction_id,
           failure_reason = EXCLUDED.failure_reason`,
        [
          refund.id,
          refund.paymentId,
          refund.orderId,
          refund.userId,
          refund.method,
          refund.currency,
          refund.amountMinor,
          refund.reason,
          refund.status,
          refund.gatewayTransactionId,
          refund.failureReason,
          refund.createdAt,
        ],
      );
    } catch (error) {
      // Unique violation on payment_id: another refund for this payment
      // already exists (race guard on top of the pre-check in RefundService).
      if (isUniqueViolation(error)) {
        throw new ConflictError('A refund for this payment already exists or is in progress');
      }
      throw error;
    }
  }

  async findByPaymentId(paymentId: string): Promise<Refund | null> {
    const result = await this.pool.query<RefundRow>(
      `SELECT id, payment_id, order_id, user_id, method, currency, amount_minor, reason, status,
              gateway_transaction_id, failure_reason, created_at
       FROM payments.refunds WHERE payment_id = $1 LIMIT 1`,
      [paymentId],
    );
    return result.rows.length > 0 ? mapRow(result.rows[0]) : null;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}

function mapRow(row: RefundRow): Refund {
  return Refund.rehydrate({
    id: row.id,
    paymentId: row.payment_id,
    orderId: row.order_id,
    userId: row.user_id,
    method: row.method as PaymentMethod,
    currency: row.currency as Currency,
    amountMinor: Number(row.amount_minor),
    reason: row.reason,
    status: row.status as RefundStatus,
    gatewayTransactionId: row.gateway_transaction_id,
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at),
  });
}
