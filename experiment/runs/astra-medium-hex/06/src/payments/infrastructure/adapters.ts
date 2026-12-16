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
    const result = await this.db.query<CapturedPayment>(
      'SELECT reference, method, json_build_object(\'minorUnits\', amount_kopecks, \'currency\', currency) AS amount FROM payments WHERE order_id=$1', [id]);
    return result.rows[0] ?? null;
  }
  async recordRefund(orderId: string, amount: Money, reference: string, reason: string) {
    await this.db.query('INSERT INTO refunds(order_id, amount_kopecks, reference, currency, reason) VALUES ($1,$2,$3,$4,$5)',
      [orderId, amount.minorUnits, reference, amount.currency, reason]);
  }
  async record(id: string, amount: Money, ref: string, method: PaymentChoice['method']) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference,method,currency) VALUES ($1,$2,$3,$4,$5)',
      [id, amount.minorUnits, ref, method, amount.currency]);
  }
}
export class PgPaymentReader implements PaymentReader {
  constructor(private db: Pool) {}

  async list() {
    const result = await this.db.query<PaymentEntry>(`
      SELECT p.order_id AS "orderId", p.reference, p.method,
             json_build_object('minorUnits', p.amount_kopecks, 'currency', p.currency) AS amount,
             (r.order_id IS NOT NULL) AS refunded
      FROM payments p LEFT JOIN refunds r ON r.order_id = p.order_id
      ORDER BY p.order_id`);
    return result.rows;
  }
}
