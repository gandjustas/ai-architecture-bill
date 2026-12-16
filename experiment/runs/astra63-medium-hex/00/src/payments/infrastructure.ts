import type { PoolClient } from 'pg';
import type { CardGateway, PaymentRepository } from './application';

export const stubGateway: CardGateway = {
  async charge(id, amount, token) {
    return token === 'tok_success' ? 'stub-' + id + '-' + amount : null;
  }
};
export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async record(id: string, amount: number, reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,reference) VALUES ($1,$2,$3)',
      [id,amount,reference]);
  }
}
