import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { PaymentEntry, PaymentReader } from '../list-payments';
import { Money } from '../../shared/money';
import { CapturedPayment, PaymentGateway, PaymentRepository } from '../application';
import { PaymentChoice } from '../contracts';

export class MockCardGateway implements PaymentGateway {
  async refund(paymentReference: string, _amount: Money, _reason: string) {
    return 'card-refund-' + paymentReference + '-' + randomUUID();
  }
  async charge(_order: string, _amount: Money, token: string) {
    return token === 'tok_success' ? randomUUID() : null;
  }
}
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async captured(id: string) {
    const result = await this.db.query<CapturedPayment & { requestKey: string | null; refundedMinorUnits: number }>(`
      SELECT reference, method, request_key AS "requestKey",
        json_build_object('minorUnits', amount_kopecks, 'currency', currency) AS amount,
        COALESCE((SELECT sum(r.amount_kopecks) FROM refunds r WHERE r.payment_reference=p.reference),0)::float8 AS "refundedMinorUnits"
      FROM payments p WHERE order_id=$1 ORDER BY reference`, [id]);
    return result.rows;
  }
  async recordRefund(orderId: string, payment: CapturedPayment, minorUnits: number, reference: string, reason: string, returnId?: string) {
    await this.db.query(`INSERT INTO refunds(order_id,payment_reference,captured_amount_kopecks,amount_kopecks,reference,currency,reason,return_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [orderId, payment.reference, payment.amount.minorUnits, minorUnits, reference, payment.amount.currency, reason, returnId ?? null]);
  }
  async record(id: string, amount: Money, ref: string, method: PaymentChoice['method'], requestKey?: string) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference,method,currency,request_key) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, amount.minorUnits, ref, method, amount.currency, requestKey ?? null]);
  }
}
export class PgPaymentReader implements PaymentReader {
  constructor(private db: Pool) {}

  async list(region: string | null) {
    const result = await this.db.query<PaymentEntry>(`
      SELECT p.order_id AS "orderId", p.reference, p.method,
             json_build_object('minorUnits', p.amount_kopecks, 'currency', p.currency) AS amount,
             COALESCE(r.total,0)::float8 AS "refundedMinorUnits",
             (r.total IS NOT NULL AND r.total = p.amount_kopecks) AS refunded
      FROM payments p
      LEFT JOIN LATERAL (SELECT sum(amount_kopecks) AS total FROM refunds WHERE payment_reference=p.reference) r ON true
      JOIN order_delivery_regions d ON d.order_id=p.order_id
      WHERE d.delivery_region=$1
      ORDER BY p.order_id,p.reference`, [region]);
    return result.rows;
  }
}
