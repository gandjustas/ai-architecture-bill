import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { CardGateway, PaymentRepository } from '../application';

export class MockGateway implements CardGateway {
  async charge(_order: string, _amount: number, token: string) {
    return token === 'tok_success' ? randomUUID() : null;
  }
}
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async record(id: string, amount: number, ref: string) {
    await this.db.query('INSERT INTO payments(order_id,amount_kopecks,reference) VALUES ($1,$2,$3)', [id,amount,ref]);
  }
}
