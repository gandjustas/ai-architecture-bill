import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Currency } from '../shared';
import type { Gateways, PaymentRepository, PaymentHistoryRepository } from './application';
import type { PaymentChoice, PaymentSummary } from './api';

export class PgPaymentHistory implements PaymentHistoryRepository {
  constructor(private db: Pool) {}
  async list(region: string): Promise<PaymentSummary[]> {
    type Row = Omit<PaymentSummary, 'amount' | 'refundedAmount'> & { amount: string; refundedAmount: string };
    const result = await this.db.query<Row>(`
      SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method, p.amount, p.currency,
             p.paid_at AS "paidAt", r.latest AS "refundedAt", r.reason AS "refundReason",
             COALESCE(r.total,0) AS "refundedAmount", COALESCE(r.history,'[]'::json) AS refunds
      FROM payments p
      JOIN order_payment_regions scope ON scope.order_id = p.order_id
      LEFT JOIN LATERAL (
        SELECT sum(amount) AS total, max(refunded_at) AS latest,
               (array_agg(reason ORDER BY refunded_at DESC,id DESC))[1] AS reason,
               json_agg(json_build_object('amount',amount,'reason',reason,'refundedAt',refunded_at)
                        ORDER BY refunded_at,id) AS history
        FROM refunds WHERE payment_id=p.id
      ) r ON true
      WHERE scope.delivery_region = $1
      ORDER BY p.paid_at DESC, p.id`, [region]);
    return result.rows.map(row => ({ ...row, amount: Number(row.amount), refundedAmount: Number(row.refundedAmount) }));
  }
}

export const stubGateway = {
  async charge(id: string, amount: number, currency: Currency, token: string) {
    return token === 'tok_success' ? 'stub-' + currency + '-' + id + '-' + randomUUID() + '-' + amount : null;
  },
  async refund(transaction: string, amount: number, currency: Currency, reason: string) {
    if (!reason.trim()) return null;
    const legacyRub = currency === 'RUB' && /^stub-[a-f0-9-]{36}-\d+$/i.test(transaction);
    if (!legacyRub && !transaction.startsWith('stub-' + currency + '-')) return null;
    const charged = Number(transaction.slice(transaction.lastIndexOf('-') + 1));
    if (!Number.isSafeInteger(charged) || amount <= 0 || amount > charged) return null;
    return 'card-refund-' + transaction + '-' + randomUUID();
  }
};

export const cardAdapter: Gateways['card'] = {
  charge: (id, amount, currency, choice) => stubGateway.charge(id, amount, currency, choice.cardToken),
  refund: (reference, amount, currency, reason) => stubGateway.refund(reference, amount, currency, reason)
};

export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async findAll(id: string) {
    const { rows } = await this.db.query<{
      id: string; method: PaymentChoice['method']; amount: string; currency: Currency; reference: string;
      refundedAmount: string;
    }>(`SELECT p.id,p.method,p.amount,p.currency,p.reference,
               COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.payment_id=p.id),0) AS "refundedAmount"
        FROM payments p WHERE p.order_id=$1 ORDER BY p.paid_at,p.id`, [id]);
    return rows.map(payment => ({ ...payment, amount: Number(payment.amount),
      refundedAmount: Number(payment.refundedAmount) }));
  }
  async recordRefund(id: string, reference: string, currency: Currency, reason: string, amount: number) {
    await this.db.query('INSERT INTO refunds(payment_id,reference,currency,reason,amount) VALUES ($1,$2,$3,$4,$5)',
      [id,reference,currency,reason,amount]);
  }
  async record(id: string, amount: number, currency: Currency, method: PaymentChoice['method'], reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,currency,method,reference) VALUES ($1,$2,$3,$4,$5)',
      [id,amount,currency,method,reference]);
  }
}
