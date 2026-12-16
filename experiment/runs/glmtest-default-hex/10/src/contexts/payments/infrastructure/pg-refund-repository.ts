import { Database } from '../../../shared/infrastructure/database';
import { Currency } from '../../../shared/money';
import { Refund, RefundItem, RefundStatus } from '../domain/refund';
import { PaymentMethod } from '../domain/payment';
import { RefundRepository } from '../domain/ports';

interface RefundRow {
  id: string;
  operation_id: string;
  order_id: string;
  payment_id: string;
  method: string;
  status: string;
  amount_minor: string | number;
  currency: string;
  reference: string | null;
  failure_reason: string | null;
  reason: string | null;
  items: RefundItem[] | null;
  created_at: Date;
}

function mapRow(row: RefundRow): Refund {
  return {
    id: row.id,
    operationId: row.operation_id,
    orderId: row.order_id,
    paymentId: row.payment_id,
    method: row.method as PaymentMethod,
    status: row.status as RefundStatus,
    amountMinorUnits: Number(row.amount_minor),
    currency: row.currency as Currency,
    reference: row.reference,
    failureReason: row.failure_reason,
    reason: row.reason,
    items: row.items ?? null,
    createdAt: new Date(row.created_at),
  };
}

const REFUND_COLUMNS =
  'id, operation_id, order_id, payment_id, method, status, amount_minor, currency, reference, failure_reason, reason, items, created_at';

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: Database) {}

  async save(refund: Refund): Promise<void> {
    await this.db.execute(
      `INSERT INTO refunds (id, operation_id, order_id, payment_id, method, status, amount_minor, currency, reference, failure_reason, reason, items, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        refund.id,
        refund.operationId,
        refund.orderId,
        refund.paymentId,
        refund.method,
        refund.status,
        refund.amountMinorUnits,
        refund.currency,
        refund.reference,
        refund.failureReason,
        refund.reason,
        refund.items === null ? null : JSON.stringify(refund.items),
        refund.createdAt,
      ],
    );
  }

  /** All refund attempts for the order, oldest first. */
  async listByOrderId(orderId: string): Promise<Refund[]> {
    const rows = await this.db.query<RefundRow>(
      `SELECT ${REFUND_COLUMNS} FROM refunds WHERE order_id = $1::uuid
       ORDER BY created_at ASC, id ASC`,
      [orderId],
    );
    return rows.map(mapRow);
  }
}
