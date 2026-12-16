import type { Queryable } from '../../infrastructure/database';
import type { Payment, PaymentsRepository, Refund, RefundablePayment } from '../ports';

type PaymentRow = Omit<Payment, 'amountMinorUnits'> & { amountMinorUnits: string };

const paymentFields = 'id, order_id AS "orderId", amount_minor_units AS "amountMinorUnits", currency, method, reference';

function toPayment(row: PaymentRow): Payment {
  return { ...row, amountMinorUnits: Number(row.amountMinorUnits) };
}

export class PostgresPayments implements PaymentsRepository {
  constructor(private readonly db: Queryable) {}

  async insert(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (id, order_id, amount_minor_units, currency, method, reference) VALUES ($1, $2, $3, $4, $5, $6)',
      [payment.id, payment.orderId, payment.amountMinorUnits, payment.currency, payment.method, payment.reference],
    );
  }

  async listRefundableByOrderId(orderId: string): Promise<RefundablePayment[]> {
    const result = await this.db.query<PaymentRow & { refundableMinorUnits: string }>(
      `SELECT ${paymentFields}, refundable AS "refundableMinorUnits"
       FROM payments
       CROSS JOIN LATERAL (
         SELECT payments.amount_minor_units - COALESCE(SUM(refunds.amount_minor_units), 0) AS refundable
         FROM refunds WHERE refunds.payment_id = payments.id
       ) AS balance
       WHERE order_id = $1 AND refundable > 0
       ORDER BY sequence_no`, [orderId],
    );
    return result.rows.map(({ refundableMinorUnits, ...payment }) => ({
      ...toPayment(payment), refundableMinorUnits: Number(refundableMinorUnits),
    }));
  }

  async listForOrders(orderIds: string[]): Promise<Payment[]> {
    const result = await this.db.query<PaymentRow>(
      `SELECT ${paymentFields} FROM payments WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, id`, [orderIds],
    );
    return result.rows.map(toPayment);
  }

  async insertRefund(refund: Refund): Promise<void> {
    await this.db.query(
      `INSERT INTO refunds (refund_id, payment_id, order_id, amount_minor_units, currency, reference, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [refund.refundId, refund.paymentId, refund.orderId, refund.amountMinorUnits, refund.currency, refund.reference, refund.reason],
    );
  }
}
