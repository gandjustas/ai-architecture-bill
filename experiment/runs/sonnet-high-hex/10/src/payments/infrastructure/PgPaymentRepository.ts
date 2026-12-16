import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { Currency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentStatus } from '../domain/Payment';
import { PaymentMethod } from '../domain/PaymentInstrument';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  region: string; // регион заказа (снимок)
  amount_kopecks: string;
  currency: Currency;
  method: PaymentMethod;
  payer_reference: string;
  status: PaymentStatus;
  refunded_kopecks: string; // сколько уже возвращено по платежу
  transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(payment: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, customer_id, region, amount_kopecks, currency, method, payer_reference,
                             status, refunded_kopecks, transaction_id, failure_reason, created_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO UPDATE
         SET status = EXCLUDED.status, refunded_kopecks = EXCLUDED.refunded_kopecks,
             transaction_id = EXCLUDED.transaction_id,
             failure_reason = EXCLUDED.failure_reason, completed_at = EXCLUDED.completed_at`,
      [
        payment.id,
        payment.orderId,
        payment.customerId,
        payment.region,
        payment.amountKopecks,
        payment.currency,
        payment.method,
        payment.payerReference,
        payment.status,
        payment.refundedKopecks,
        payment.transactionId,
        payment.failureReason,
        payment.createdAt,
        payment.completedAt,
      ],
    );
  }

  async findById(id: string): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async list(filter: { customerId?: string; orderId?: string; region?: Region }): Promise<Payment[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.region) {
      params.push(filter.region);
      conditions.push(`region = $${params.length}`);
    }
    if (filter.customerId) {
      params.push(filter.customerId);
      conditions.push(`customer_id = $${params.length}`);
    }
    if (filter.orderId) {
      params.push(filter.orderId);
      conditions.push(`order_id = $${params.length}`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.db.query<PaymentRow>(
      `SELECT * FROM payments ${where} ORDER BY created_at DESC, id`,
      params,
    );
    return rows.map(toPayment);
  }

  async findSucceededByOrderId(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED' ORDER BY created_at, id`,
      [orderId],
    );
    return rows.map(toPayment);
  }
}

function toPayment(row: PaymentRow): Payment {
  return Payment.restore({
    id: row.id,
    orderId: row.order_id,
    customerId: row.customer_id,
    region: row.region,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency,
    method: row.method,
    payerReference: row.payer_reference,
    status: row.status,
    refundedKopecks: Number(row.refunded_kopecks),
    transactionId: row.transaction_id,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  });
}
