import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { PaymentGateway, PaymentRepository } from '../application';
import { PaymentChoice } from '../contracts';

export class MockCardGateway implements PaymentGateway {
  async charge(_order: string, _amount: number, token: string) {
    return token === 'tok_success' ? randomUUID() : null;
  }
}
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async record(id: string, amount: number, ref: string, method: PaymentChoice['method']) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference,method) VALUES ($1,$2,$3,$4)',
      [id, amount, ref, method]);
  }
}
