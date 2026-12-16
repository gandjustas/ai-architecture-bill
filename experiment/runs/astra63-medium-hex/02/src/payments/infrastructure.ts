import type { PoolClient } from 'pg';
import type { Gateways, PaymentRepository } from './application';
import type { PaymentChoice } from './api';

export const stubGateway = {
  async charge(id: string, amount: number, token: string) {
    return token === 'tok_success' ? 'stub-' + id + '-' + amount : null;
  },
  async refund(transaction: string, amount: number) {
    if (!transaction.startsWith('stub-') || !transaction.endsWith('-' + amount)) return null;
    return 'card-refund-' + transaction;
  }
};

export const cardAdapter: Gateways['card'] = {
  charge: (id, amount, choice) => stubGateway.charge(id, amount, choice.cardToken),
  refund: (reference, amount) => stubGateway.refund(reference, amount)
};

export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async find(id: string) {
    const { rows } = await this.db.query<{
      method: PaymentChoice['method']; amount: string; reference: string
    }>('SELECT method,amount,reference FROM payments WHERE order_id=$1', [id]);
    const payment = rows[0];
    return payment && { ...payment, amount: Number(payment.amount) };
  }
  async recordRefund(id: string, reference: string) {
    await this.db.query('INSERT INTO refunds(order_id,reference) VALUES ($1,$2)', [id,reference]);
  }
  async record(id: string, amount: number, method: PaymentChoice['method'], reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,method,reference) VALUES ($1,$2,$3,$4)',
      [id,amount,method,reference]);
  }
}
