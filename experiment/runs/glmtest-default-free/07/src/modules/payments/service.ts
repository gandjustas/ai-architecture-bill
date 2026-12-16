import { query, withTransaction } from '../../db';
import type { Currency } from '../../types';

type PaymentMethod = 'card' | 'paypal';
type PaymentStatus = 'created' | 'succeeded' | 'declined';

export interface PaymentRecord {
  id: number;
  orderId: number;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  currency: Currency;
  cardLast4: string | null;
  accountEmail: string | null;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

interface PaymentRecordRow {
  id: number;
  order_id: number;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: number;
  currency: Currency;
  card_last4: string | null;
  account_email: string | null;
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

function mapRecord(row: PaymentRecordRow): PaymentRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    method: row.method,
    status: row.status,
    amount: row.amount,
    currency: row.currency,
    cardLast4: row.card_last4,
    accountEmail: row.account_email,
    transactionId: row.transaction_id,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Lists payments across all orders (newest first). Only staff roles can call
 * this; optionally filtered by order id.
 */
export async function listPayments(orderId?: number): Promise<PaymentRecord[]> {
  return withTransaction(async (client) => {
    const where = orderId === undefined ? '' : 'WHERE order_id = $1';
    const params = orderId === undefined ? [] : [orderId];
    const { rows } = await client.query<PaymentRecordRow>(
      `SELECT id, order_id, method, status, amount, currency, card_last4, account_email, transaction_id, failure_reason, created_at
       FROM payments ${where}
       ORDER BY id DESC`,
      params,
    );
    return rows.map(mapRecord);
  });
}
