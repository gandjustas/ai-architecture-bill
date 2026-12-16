import { withTransaction } from '../../db';
import type { AuthUser, Currency } from '../../types';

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
 * Lists payments of the caller's region (newest first). Staff roles only;
 * optionally filtered by order id.
 */
export async function listPayments(user: AuthUser, orderId?: number): Promise<PaymentRecord[]> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<PaymentRecordRow>(
      `SELECT p.id, p.order_id, p.method, p.status, p.amount, p.currency, p.card_last4, p.account_email, p.transaction_id, p.failure_reason, p.created_at
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.delivery_region = $1 ${orderId !== undefined ? 'AND p.order_id = $2' : ''}
       ORDER BY p.id DESC`,
      orderId !== undefined ? [user.region, orderId] : [user.region],
    );
    return rows.map(mapRecord);
  });
}
