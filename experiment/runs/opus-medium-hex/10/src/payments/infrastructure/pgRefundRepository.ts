import { Currency } from '../../shared/domain/currency';
import { ConflictError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';
import { Database, isUniqueViolation } from '../../shared/infrastructure/database';
import { RefundRepository } from '../application/ports';
import { PaymentMethod } from '../domain/payment';
import { Refund } from '../domain/refund';

interface RefundRow {
  id: string;
  request_key: string;
  payment_id: string;
  order_id: string;
  customer_id: string;
  amount_minor: string; // BIGINT
  currency: Currency;
  method: PaymentMethod;
  provider_refund_id: string;
  reason: string;
  created_at: Date;
}

function toRefund(row: RefundRow): Refund {
  return Refund.restore({
    id: row.id,
    requestKey: row.request_key,
    paymentId: row.payment_id,
    orderId: row.order_id,
    customerId: row.customer_id,
    amount: Money.of(Number(row.amount_minor), row.currency),
    method: row.method,
    providerRefundId: row.provider_refund_id,
    reason: row.reason,
    createdAt: row.created_at,
  });
}

/** По одному платежу может быть несколько возвратов; уникален только ключ запроса. */
export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: Database) {}

  async save(refund: Refund): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO payments.refunds
           (id, request_key, payment_id, order_id, customer_id, amount_minor, currency, method,
            provider_refund_id, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          refund.id,
          refund.requestKey,
          refund.paymentId,
          refund.orderId,
          refund.customerId,
          refund.amount.amountMinor,
          refund.amount.currency,
          refund.method,
          refund.providerRefundId,
          refund.reason,
          refund.createdAt,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('Этот возврат уже выполнен', 'ALREADY_REFUNDED');
      }
      throw error;
    }
  }

  async findByRequestKey(requestKey: string): Promise<Refund | null> {
    const rows = await this.db.query<RefundRow>('SELECT * FROM payments.refunds WHERE request_key = $1', [requestKey]);
    return rows[0] ? toRefund(rows[0]) : null;
  }

  async listByOrder(orderId: string): Promise<Refund[]> {
    const rows = await this.db.query<RefundRow>(
      'SELECT * FROM payments.refunds WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map(toRefund);
  }
}
