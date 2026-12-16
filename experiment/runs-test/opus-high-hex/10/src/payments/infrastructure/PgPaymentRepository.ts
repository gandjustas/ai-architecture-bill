import type { Currency } from '../../shared/domain/money';
import type { Region } from '../../shared/domain/region';
import { type Database, isUuid } from '../../shared/infrastructure/Database';
import type { CardBrand } from '../domain/Card';
import { Payment, type PaymentMethod, type PaymentStatus } from '../domain/Payment';
import type { PaymentFilter, PaymentRepository } from '../domain/PaymentRepository';

interface PaymentRow {
  id: string;
  order_id: string;
  payer_id: string;
  order_region: Region | null;
  amount_kopecks: string;
  currency: Currency;
  method: PaymentMethod;
  status: PaymentStatus;
  card_last4: string | null;
  card_brand: CardBrand | null;
  provider_reference: string | null;
  approval_url: string | null;
  gateway_transaction_id: string | null;
  failure_reason: string | null;
  refunded_at: Date | null;
  refunded_kopecks: string;
  created_at: Date;
  updated_at: Date;
}

const toDomain = (r: PaymentRow): Payment =>
  Payment.restore({
    id: r.id,
    orderId: r.order_id,
    payerId: r.payer_id,
    orderRegion: r.order_region,
    amountKopecks: Number(r.amount_kopecks),
    currency: r.currency,
    method: r.method,
    status: r.status,
    cardLast4: r.card_last4,
    cardBrand: r.card_brand,
    providerReference: r.provider_reference,
    approvalUrl: r.approval_url,
    gatewayTransactionId: r.gateway_transaction_id,
    failureReason: r.failure_reason,
    refundedAt: r.refunded_at,
    refundedKopecks: Number(r.refunded_kopecks),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Payment | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIdForUpdate(id: string): Promise<Payment | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id', [orderId]);
    return rows.map(toDomain);
  }

  async list(filter: PaymentFilter, limit: number): Promise<Payment[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      where.push(`${column} = $${params.length}`);
    };
    if (!isUuid(filter.visibleTo.payerId)) return [];
    params.push(filter.visibleTo.payerId);
    if (filter.visibleTo.region === null) {
      where.push(`payer_id = $${params.length}`);
    } else {
      params.push(filter.visibleTo.region);
      where.push(`(payer_id = $${params.length - 1} OR order_region = $${params.length})`);
    }
    if (filter.orderId !== undefined) {
      if (!isUuid(filter.orderId)) return [];
      add('order_id', filter.orderId);
    }
    if (filter.status !== undefined) add('status', filter.status);
    if (filter.method !== undefined) add('method', filter.method);
    params.push(limit);
    const sql = `SELECT * FROM payments ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id LIMIT $${params.length}`;
    const rows = await this.db.query<PaymentRow>(sql, params);
    return rows.map(toDomain);
  }

  async save(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, payer_id, amount_kopecks, currency, method, status, card_last4, card_brand,
                             provider_reference, approval_url, gateway_transaction_id, failure_reason, refunded_at, created_at, updated_at,
                             order_region, refunded_kopecks)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         gateway_transaction_id = EXCLUDED.gateway_transaction_id,
         failure_reason = EXCLUDED.failure_reason,
         refunded_at = EXCLUDED.refunded_at,
         refunded_kopecks = EXCLUDED.refunded_kopecks,
         updated_at = EXCLUDED.updated_at`,
      [
        p.id, p.orderId, p.payerId, p.amountKopecks, p.currency, p.method, p.status, p.cardLast4, p.cardBrand,
        p.providerReference, p.approvalUrl, p.gatewayTransactionId, p.failureReason, p.refundedAt, p.createdAt, p.updatedAt,
        p.orderRegion, p.refundedKopecks,
      ],
    );
  }
}
