import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Currency } from '../shared';
import type { Gateways, PaymentRepository, PaymentHistoryRepository } from './application';
import type { PaymentChoice, PaymentSummary } from './api';

export class PgPaymentHistory implements PaymentHistoryRepository {
  constructor(private db: Pool) {}
  async list(region: string): Promise<PaymentSummary[]> {
    type Row = Omit<PaymentSummary, 'amount'> & { amount: string };
    const result = await this.db.query<Row>(`
      SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method, p.amount, p.currency,
             p.paid_at AS "paidAt", r.refunded_at AS "refundedAt", r.reason AS "refundReason"
      FROM payments p
      JOIN order_payment_regions scope ON scope.order_id = p.order_id
      LEFT JOIN refunds r ON r.payment_id = p.id
      WHERE scope.delivery_region = $1
      ORDER BY p.paid_at DESC, p.id`, [region]);
    return result.rows.map(row => ({ ...row, amount: Number(row.amount) }));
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
    if (!transaction.endsWith('-' + amount)) return null;
    return 'card-refund-' + transaction;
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
      id: string; method: PaymentChoice['method']; amount: string; currency: Currency; reference: string
    }>('SELECT id,method,amount,currency,reference FROM payments WHERE order_id=$1 ORDER BY paid_at,id', [id]);
    return rows.map(payment => ({ ...payment, amount: Number(payment.amount) }));
  }
  async recordRefund(id: string, reference: string, currency: Currency, reason: string) {
    await this.db.query('INSERT INTO refunds(payment_id,reference,currency,reason) VALUES ($1,$2,$3,$4)',
      [id,reference,currency,reason]);
  }
  async record(id: string, amount: number, currency: Currency, method: PaymentChoice['method'], reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,currency,method,reference) VALUES ($1,$2,$3,$4,$5)',
      [id,amount,currency,method,reference]);
  }
}
