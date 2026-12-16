import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { Money } from '../../shared/money';
import { CapturedPayment, PaymentGateway, PaymentRepository } from '../application';
import { PaymentChoice } from '../contracts';

export class MockCardGateway implements PaymentGateway {
  async refund(paymentReference: string, _amount: Money) {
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
  async recordRefund(orderId: string, amount: Money, reference: string) {
    await this.db.query('INSERT INTO refunds(order_id, amount_kopecks, reference, currency) VALUES ($1,$2,$3,$4)',
      [orderId, amount.minorUnits, reference, amount.currency]);
  }
  async record(id: string, amount: Money, ref: string, method: PaymentChoice['method']) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference,method,currency) VALUES ($1,$2,$3,$4,$5)',
      [id, amount.minorUnits, ref, method, amount.currency]);
  }
}
