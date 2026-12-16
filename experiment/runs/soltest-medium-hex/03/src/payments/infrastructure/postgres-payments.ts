import type { Queryable } from '../../infrastructure/database';
import type { Payment, PaymentsRepository, Refund } from '../ports';

type PaymentRow = Omit<Payment, 'amountMinorUnits'> & { amountMinorUnits: string };

export class PostgresPayments implements PaymentsRepository {
  constructor(private readonly db: Queryable) {}

  async insert(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (order_id, amount_minor_units, currency, method, reference) VALUES ($1, $2, $3, $4, $5)',
      [payment.orderId, payment.amountMinorUnits, payment.currency, payment.method, payment.reference],
    );
  }

  async findByOrderId(orderId: string): Promise<Payment | null> {
    const result = await this.db.query<PaymentRow>(
      `SELECT order_id AS "orderId", amount_minor_units AS "amountMinorUnits", currency, method, reference
       FROM payments WHERE order_id = $1`,
      [orderId],
    );
    const payment = result.rows[0];
    return payment ? { ...payment, amountMinorUnits: Number(payment.amountMinorUnits) } : null;
  }

  async insertRefund(refund: Refund): Promise<void> {
    await this.db.query(
      'INSERT INTO refunds (order_id, amount_minor_units, currency, reference) VALUES ($1, $2, $3, $4)',
      [refund.orderId, refund.amountMinorUnits, refund.currency, refund.reference],
    );
  }
}
