import { PgDatabase, isUuid } from '../../infrastructure/db/pg-database';
import { Currency } from '../../shared/kernel/money';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentMethodType, PaymentStatus } from '../domain/payment';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: number;
  currency: Currency;
  method: PaymentMethodType;
  status: PaymentStatus;
  card_last4: string | null;
  payer_email: string | null;
  external_reference: string | null;
  decline_reason: string | null;
  region: string | null;
  created_at: Date;
}

const toPayment = (row: PaymentRow) =>
  Payment.record({
    id: row.id,
    orderId: row.order_id,
    amountKopecks: row.amount_kopecks,
    currency: row.currency,
    method: row.method,
    status: row.status,
    cardLast4: row.card_last4,
    payerEmail: row.payer_email,
    externalReference: row.external_reference,
    declineReason: row.decline_reason,
    region: row.region,
    createdAt: row.created_at,
  });

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: PgDatabase) {}

  async add(payment: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, amount_kopecks, currency, method, status, card_last4,
                             payer_email, external_reference, decline_reason, region, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        payment.id,
        payment.orderId,
        payment.amountKopecks,
        payment.currency,
        payment.method,
        payment.status,
        payment.cardLast4,
        payment.payerEmail,
        payment.externalReference,
        payment.declineReason,
        payment.region,
        payment.createdAt,
      ],
    );
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map(toPayment);
  }

  async findById(id: string): Promise<Payment | null> {
    if (!isUuid(id)) {
      return null;
    }
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async findAll(filter: { orderId?: string; region?: string } = {}): Promise<Payment[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.orderId !== undefined) {
      if (!isUuid(filter.orderId)) {
        return [];
      }
      params.push(filter.orderId);
      conditions.push(`order_id = $${params.length}`);
    }
    if (filter.region !== undefined) {
      params.push(filter.region);
      conditions.push(`region = $${params.length}`);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.db.query<PaymentRow>(
      `SELECT * FROM payments${where} ORDER BY created_at DESC, id`,
      params,
    );
    return rows.map(toPayment);
  }

  async findApprovedByOrderId(orderId: string): Promise<Payment[]> {
    if (!isUuid(orderId)) {
      return [];
    }
    const { rows } = await this.db.query<PaymentRow>(
      "SELECT * FROM payments WHERE order_id = $1 AND status = 'approved' ORDER BY created_at, id",
      [orderId],
    );
    return rows.map(toPayment);
  }
}
