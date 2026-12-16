import type { Pool } from 'pg';
import type { RefundsRepository } from '../../contexts/payments/ports/refundRepository.js';
import type { Refund, RefundStatus, RefundItem } from '../../contexts/payments/domain/refund.js';
import type { PaymentMethod } from '../../contexts/payments/domain/payment.js';
import type { Currency } from '../../shared/currency.js';
import type { TransactionHandle } from '../../shared/transaction.js';

interface RefundRow {
  id: string;
  order_id: string;
  payment_id: string;
  method: string;
  amount_kopecks: string | number;
  currency: string;
  status: string;
  provider_ref: string | null;
  reason: string | null;
  items: unknown;
  created_at: Date;
}

function rowToRefund(row: RefundRow): Refund {
  let items: RefundItem[] | null = null;
  if (row.items !== null && row.items !== undefined) {
    const raw = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
    if (Array.isArray(raw)) {
      items = raw as RefundItem[];
    }
  }
  return {
    id: row.id,
    orderId: row.order_id,
    paymentId: row.payment_id,
    method: row.method as PaymentMethod,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency as Currency,
    status: row.status as RefundStatus,
    providerRef: row.provider_ref,
    reason: row.reason,
    items,
    createdAt: row.created_at,
  };
}

export class PgRefundsRepository implements RefundsRepository {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  async create(
    input: {
      orderId: string;
      paymentId: string;
      method: PaymentMethod;
      amountKopecks: number;
      currency: Currency;
      status?: RefundStatus;
      providerRef?: string | null;
      reason?: string | null;
      items?: RefundItem[] | null;
    },
    exec?: TransactionHandle,
  ): Promise<Refund> {
    const res = await this.exec(exec).query<RefundRow>(
      `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, provider_ref, reason, items)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [input.orderId, input.paymentId, input.method, input.amountKopecks, input.currency, input.status ?? 'succeeded', input.providerRef ?? null, input.reason ?? null, input.items ? JSON.stringify(input.items) : null],
    );
    const row = res.rows[0];
    if (!row) throw new Error('failed to create refund');
    return rowToRefund(row);
  }

  async findByOrderId(orderId: string, exec?: TransactionHandle): Promise<Refund[]> {
    const res = await this.exec(exec).query<RefundRow>(
      'SELECT * FROM refunds WHERE order_id = $1 ORDER BY created_at ASC',
      [orderId],
    );
    return res.rows.map(rowToRefund);
  }
}
