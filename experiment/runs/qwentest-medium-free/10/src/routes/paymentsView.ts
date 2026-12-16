import { Router } from 'express';
import { pool } from '../db';
import { currentUser, requireAuth, requireRole } from '../auth';
import type { Currency } from '../validation';

export const paymentsViewRouter = Router();

paymentsViewRouter.use(requireAuth, requireRole('support', 'admin'));

interface PaymentViewRow {
  id: number;
  order_id: number;
  user_id: number;
  order_status: string;
  method: 'card' | 'paypal';
  transaction_id: string;
  amount_kopecks: number;
  currency: Currency;
  created_at: Date;
  refund_transaction_id: string | null;
}

paymentsViewRouter.get('/', async (req, res) => {
  const user = currentUser(req);
  const { rows } = await pool.query<PaymentViewRow>(
    `SELECT p.id, p.order_id, o.user_id, o.status AS order_status, p.method,
            p.transaction_id, p.amount_kopecks, p.currency, p.created_at, p.refund_transaction_id
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1
     ORDER BY p.id`,
    [user.region]
  );
  res.json({
    payments: rows.map((r) => ({
      paymentId: r.id,
      orderId: r.order_id,
      userId: r.user_id,
      orderStatus: r.order_status,
      method: r.method,
      transactionId: r.transaction_id,
      amountKopecks: r.amount_kopecks,
      currency: r.currency,
      createdAt: r.created_at,
      refundTransactionId: r.refund_transaction_id,
    })),
  });
});