import type { Queryable } from '../../infrastructure/database';
import type { Payment, PaymentsRepository, Refund } from '../ports';

type PaymentRow = Omit<Payment, 'amountMinorUnits'> & { amountMinorUnits: string };

const paymentFields = 'order_id AS "orderId", amount_minor_units AS "amountMinorUnits", currency, method, reference';

function toPayment(row: PaymentRow): Payment {
  return { ...row, amountMinorUnits: Number(row.amountMinorUnits) };
}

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
      `SELECT ${paymentFields} FROM payments WHERE order_id = $1`,
      [orderId],
    );
    const payment = result.rows[0];
    return payment ? toPayment(payment) : null;
  }

  async list(): Promise<Payment[]> {
    const result = await this.db.query<PaymentRow>(`SELECT ${paymentFields} FROM payments ORDER BY order_id`);
    return result.rows.map(toPayment);
  }

  async insertRefund(refund: Refund): Promise<void> {
    await this.db.query(
      'INSERT INTO refunds (order_id, amount_minor_units, currency, reference, reason) VALUES ($1, $2, $3, $4, $5)',
      [refund.orderId, refund.amountMinorUnits, refund.currency, refund.reference, refund.reason],
    );
  }
}
