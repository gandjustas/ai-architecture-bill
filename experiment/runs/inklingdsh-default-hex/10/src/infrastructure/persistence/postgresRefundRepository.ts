import { Pool } from 'pg';
import { Refund, RefundStatus, ReturnedPosition } from '../../domain/payments/refund';
import { PaymentMethod } from '../../domain/payments/payment';
import { RefundRepository } from '../../domain/payments/refundRepository';
import { Currency } from '../../domain/shared/currency';

interface RefundRow {
  id: string;
  order_id: string;
  group_id: string;
  payment_id: string;
  method: PaymentMethod;
  amount_kopecks: string | number;
  currency: Currency;
  reason: string;
  returned_items: ReturnedPosition[] | string;
  status: RefundStatus;
  transaction_id: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, order_id, group_id, payment_id, method, amount_kopecks, currency, reason, returned_items, status, transaction_id, created_at, updated_at';

function parseReturnedItems(value: ReturnedPosition[] | string | null): ReturnedPosition[] {
  if (value == null) return [];
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => ({
    orderItemId: String(item.orderItemId),
    productId: String(item.productId),
    quantity: Number(item.quantity),
  }));
}

function toRefund(row: RefundRow): Refund {
  return {
    id: row.id,
    orderId: row.order_id,
    groupId: row.group_id,
    paymentId: row.payment_id,
    method: row.method,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency,
    reason: row.reason,
    returnedItems: parseReturnedItems(row.returned_items),
    status: row.status,
    transactionId: row.transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresRefundRepository implements RefundRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<Refund | null> {
    const { rows } = await this.pool.query<RefundRow>(
      `SELECT ${COLUMNS} FROM refunds WHERE id = $1`,
      [id],
    );
    return rows[0] ? toRefund(rows[0]) : null;
  }

  async findByPaymentId(paymentId: string): Promise<Refund[]> {
    const { rows } = await this.pool.query<RefundRow>(
      `SELECT ${COLUMNS} FROM refunds WHERE payment_id = $1 ORDER BY created_at ASC`,
      [paymentId],
    );
    return rows.map(toRefund);
  }

  async findByOrderId(orderId: string): Promise<Refund[]> {
    const { rows } = await this.pool.query<RefundRow>(
      `SELECT ${COLUMNS} FROM refunds WHERE order_id = $1 ORDER BY created_at ASC`,
      [orderId],
    );
    return rows.map(toRefund);
  }

  async save(refund: Refund): Promise<Refund> {
    const { rows } = await this.pool.query<RefundRow>(
      `INSERT INTO refunds (id, order_id, group_id, payment_id, method, amount_kopecks, currency, reason, returned_items, status, transaction_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         transaction_id = EXCLUDED.transaction_id,
         updated_at = EXCLUDED.updated_at
       RETURNING ${COLUMNS}`,
      [refund.id, refund.orderId, refund.groupId, refund.paymentId, refund.method, refund.amountKopecks, refund.currency, refund.reason, JSON.stringify(refund.returnedItems), refund.status, refund.transactionId, refund.createdAt, refund.updatedAt],
    );
    return toRefund(rows[0]!);
  }
}
