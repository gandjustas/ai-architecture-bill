import { PgDatabase, isUniqueViolation, isUuid } from '../../infrastructure/db/pg-database';
import { Currency } from '../../shared/kernel/money';
import { conflictError } from '../../shared/kernel/errors';
import { RefundRepository } from '../application/ports';
import { PaymentMethodType } from '../domain/payment';
import { Refund, RefundStatus } from '../domain/refund';

interface RefundRow {
  id: string;
  payment_id: string;
  order_id: string;
  amount_kopecks: number;
  currency: Currency;
  method: PaymentMethodType;
  status: RefundStatus;
  external_reference: string | null;
  failure_reason: string | null;
  reason: string | null;
  created_at: Date;
}

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: PgDatabase) {}

  async add(refund: Refund): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO refunds (id, payment_id, order_id, amount_kopecks, currency, method, status,
                              external_reference, failure_reason, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          refund.id,
          refund.paymentId,
          refund.orderId,
          refund.amountKopecks,
          refund.currency,
          refund.method,
          refund.status,
          refund.externalReference,
          refund.failureReason,
          refund.reason,
          refund.createdAt,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'refunds_one_succeeded_per_payment')) {
        throw conflictError('already_refunded', 'This payment has already been refunded');
      }
      throw error;
    }
  }

  async findByOrderId(orderId: string): Promise<Refund[]> {
    if (!isUuid(orderId)) {
      return [];
    }
    const { rows } = await this.db.query<RefundRow>(
      'SELECT * FROM refunds WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map(toRefund);
  }

  async findByPaymentIds(paymentIds: string[]): Promise<Refund[]> {
    if (paymentIds.length === 0) {
      return [];
    }
    const { rows } = await this.db.query<RefundRow>(
      'SELECT * FROM refunds WHERE payment_id = ANY($1::uuid[]) ORDER BY created_at, id',
      [paymentIds],
    );
    return rows.map(toRefund);
  }
}

function toRefund(row: RefundRow): Refund {
  return Refund.record({
    id: row.id,
    paymentId: row.payment_id,
    orderId: row.order_id,
    amountKopecks: row.amount_kopecks,
    currency: row.currency,
    method: row.method,
    status: row.status,
    externalReference: row.external_reference,
    failureReason: row.failure_reason,
    reason: row.reason,
    createdAt: row.created_at,
  });
}
