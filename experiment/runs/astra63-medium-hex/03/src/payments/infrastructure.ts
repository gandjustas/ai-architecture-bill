import type { PoolClient } from 'pg';
import type { Currency } from '../shared';
import type { Gateways, PaymentRepository } from './application';
import type { PaymentChoice } from './api';

export const stubGateway = {
  async charge(id: string, amount: number, currency: Currency, token: string) {
    return token === 'tok_success' ? 'stub-' + currency + '-' + id + '-' + amount : null;
  },
  async refund(transaction: string, amount: number, currency: Currency) {
    const legacyRub = currency === 'RUB' && /^stub-[a-f0-9-]{36}-\d+$/i.test(transaction);
    if (!legacyRub && !transaction.startsWith('stub-' + currency + '-')) return null;
    if (!transaction.endsWith('-' + amount)) return null;
    return 'card-refund-' + transaction;
  }
};

export const cardAdapter: Gateways['card'] = {
  charge: (id, amount, currency, choice) => stubGateway.charge(id, amount, currency, choice.cardToken),
  refund: (reference, amount, currency) => stubGateway.refund(reference, amount, currency)
};

export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async find(id: string) {
    const { rows } = await this.db.query<{
      method: PaymentChoice['method']; amount: string; currency: Currency; reference: string
    }>('SELECT method,amount,currency,reference FROM payments WHERE order_id=$1', [id]);
    const payment = rows[0];
    return payment && { ...payment, amount: Number(payment.amount) };
  }
  async recordRefund(id: string, reference: string, currency: Currency) {
    await this.db.query('INSERT INTO refunds(order_id,reference,currency) VALUES ($1,$2,$3)', [id,reference,currency]);
  }
  async record(id: string, amount: number, currency: Currency, method: PaymentChoice['method'], reference: string) {
    await this.db.query('INSERT INTO payments(order_id,amount,currency,method,reference) VALUES ($1,$2,$3,$4,$5)',
      [id,amount,currency,method,reference]);
  }
}
