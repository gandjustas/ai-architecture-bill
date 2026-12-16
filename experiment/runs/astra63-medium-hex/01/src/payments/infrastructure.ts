import type { PoolClient } from 'pg';
import type { Gateways, PaymentRepository } from './application';
import type { PaymentChoice } from './api';

export const stubGateway = {
  async charge(id: string, amount: number, token: string) {
    return token === 'tok_success' ? 'stub-' + id + '-' + amount : null;
  }
};

export const cardAdapter: Gateways['card'] = {
  charge: (id, amount, choice) => stubGateway.charge(id, amount, choice.cardToken)
};

export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async record(id: string, amount: number, method: PaymentChoice['method'], reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,method,reference) VALUES ($1,$2,$3,$4)',
      [id,amount,method,reference]);
  }
}
