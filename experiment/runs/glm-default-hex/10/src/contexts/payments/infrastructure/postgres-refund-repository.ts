import { Pool } from 'pg';
import { ConflictError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';
import { PaymentMethod } from '../../domain/payment';
import { MinorUnits } from '../../../shared/domain/money';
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
      // Defensive: any unexpected unique violation surfaces as a conflict.
      if (isUniqueViolation(error)) {
        throw new ConflictError('Refund cannot be saved');
      }
      throw error;
    }
  }

  async sumRefundedMinorByPaymentId(paymentId: string): Promise<MinorUnits> {
    const result = await this.pool.query<{ total: string | number }>(
      "SELECT COALESCE(SUM(amount_minor), 0) AS total FROM payments.refunds WHERE payment_id = $1 AND status = 'succeeded'",
      [paymentId],
    );
    return Number(result.rows[0]?.total ?? 0);
  }

  async sumRefundedMinorByOrder(orderId: string): Promise<MinorUnits> {
    const result = await this.pool.query<{ total: string | number }>(
      "SELECT COALESCE(SUM(amount_minor), 0) AS total FROM payments.refunds WHERE order_id = $1 AND status = 'succeeded'",
      [orderId],
    );
    return Number(result.rows[0]?.total ?? 0);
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
