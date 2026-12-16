import { Router } from 'express';
import { pool } from '../db';
import { requireAuth, requireRole } from '../auth';
import type { Currency } from '../validation';

export const paymentsViewRouter = Router();

paymentsViewRouter.use(requireAuth, requireRole('support', 'admin'));

interface PaymentRow {
  id: number;
  user_id: number;
  status: string;
  total_kopecks: number;
  currency: Currency;
  payment_method: 'card' | 'paypal';
  payment_transaction_id: string;
  paid_at: Date;
  refund_transaction_id: string | null;
}

paymentsViewRouter.get('/', async (_req, res) => {
  const { rows } = await pool.query<PaymentRow>(
    `SELECT id, user_id, status, total_kopecks, currency, payment_method,
            payment_transaction_id, paid_at, refund_transaction_id
     FROM orders WHERE payment_transaction_id IS NOT NULL ORDER BY id`
  );
  res.json({
    payments: rows.map((r) => ({
      orderId: r.id,
      userId: r.user_id,
      orderStatus: r.status,
      method: r.payment_method,
      transactionId: r.payment_transaction_id,
      amountKopecks: r.total_kopecks,
      currency: r.currency,
      paidAt: r.paid_at,
      refundTransactionId: r.refund_transaction_id,
    })),
  });
});