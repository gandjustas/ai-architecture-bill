import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { PaymentEntry, PaymentReader } from '../list-payments';
import { Money } from '../../shared/money';
import { CapturedPayment, PaymentGateway, PaymentRepository } from '../application';
import { PaymentChoice } from '../contracts';

export class MockCardGateway implements PaymentGateway {
  async refund(paymentReference: string, _amount: Money, _reason: string) {
    return 'card-refund-' + paymentReference;
  }
  async charge(_order: string, _amount: Money, token: string) {
    return token === 'tok_success' ? randomUUID() : null;
  }
}
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async captured(id: string) {
    const result = await this.db.query<CapturedPayment & { requestKey: string | null }>(`
      SELECT reference, method, request_key AS "requestKey",
        json_build_object('minorUnits', amount_kopecks, 'currency', currency) AS amount
      FROM payments WHERE order_id=$1 ORDER BY reference`, [id]);
    return result.rows;
  }
  async recordRefund(orderId: string, payment: CapturedPayment, reference: string, reason: string) {
    await this.db.query('INSERT INTO refunds(order_id,payment_reference,amount_kopecks,reference,currency,reason) VALUES ($1,$2,$3,$4,$5,$6)',
      [orderId, payment.reference, payment.amount.minorUnits, reference, payment.amount.currency, reason]);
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
             (r.order_id IS NOT NULL) AS refunded
      FROM payments p LEFT JOIN refunds r ON r.payment_reference = p.reference
      JOIN order_delivery_regions d ON d.order_id=p.order_id
      WHERE d.delivery_region=$1
      ORDER BY p.order_id,p.reference`, [region]);
    return result.rows;
  }
}
