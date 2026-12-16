import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { CapturedPayment, PaymentGateway, PaymentRepository } from '../application';
import { PaymentChoice } from '../contracts';

export class MockCardGateway implements PaymentGateway {
  async refund(paymentReference: string, _amountKopecks: number) {
    return 'card-refund-' + paymentReference;
  }
  async charge(_order: string, _amount: number, token: string) {
    return token === 'tok_success' ? randomUUID() : null;
  }
}
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async captured(id: string) {
    const result = await this.db.query<CapturedPayment>(
      'SELECT reference, method, amount_kopecks::double precision AS "amountKopecks" FROM payments WHERE order_id=$1', [id]);
    return result.rows[0] ?? null;
  }
  async recordRefund(orderId: string, amount: number, reference: string) {
    await this.db.query('INSERT INTO refunds(order_id, amount_kopecks, reference) VALUES ($1,$2,$3)',
      [orderId, amount, reference]);
  }
  async record(id: string, amount: number, ref: string, method: PaymentChoice['method']) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference,method) VALUES ($1,$2,$3,$4)',
      [id, amount, ref, method]);
  }
}
