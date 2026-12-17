import { Pool } from 'pg';
import { Refund, RefundItem } from '../../../domain/payments/refund';
import { RefundRepository } from '../../../domain/payments/ports';
import { PaymentMethod } from '../../../domain/payments/payment';
import { Currency } from '../../../domain/shared/currency';

interface RefundRow {
  id: string;
  payment_id: string;
  order_id: string;
  amount_cents: number;
  currency: Currency;
  method: PaymentMethod;
  reason: string;
  refund_items: RefundItem[];
  created_at: Date;
}

function mapRow(row: RefundRow): Refund {
  return {
    id: row.id,
    paymentId: row.payment_id,
    orderId: row.order_id,
    amountCents: row.amount_cents,
    currency: row.currency,
    method: row.method,
    reason: row.reason,
    items: row.refund_items ?? [],
    createdAt: row.created_at,
  };
}

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly pool: Pool) {}

  async save(refund: Refund): Promise<void> {
    await this.pool.query(
      `INSERT INTO refunds (id, payment_id, order_id, amount_cents, currency, method, reason, refund_items, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        refund.id,
        refund.paymentId,
        refund.orderId,
        refund.amountCents,
        refund.currency,
        refund.method,
        refund.reason,
        JSON.stringify(refund.items),
        refund.createdAt,
      ],
    );
  }

  async findByOrder(orderId: string): Promise<Refund[]> {
    const result = await this.pool.query<RefundRow>(
      'SELECT * FROM refunds WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return result.rows.map(mapRow);
  }
}