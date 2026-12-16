import type { Currency } from '../../shared/domain/money';
import { type Database, isUuid } from '../../shared/infrastructure/Database';
import type { PaymentMethod } from '../domain/Payment';
import { Refund } from '../domain/Refund';
import type { RefundRepository } from '../domain/RefundRepository';

interface RefundRow {
  id: string;
  payment_id: string;
  order_id: string;
  method: PaymentMethod;
  amount_kopecks: string;
  currency: Currency;
  provider_refund_id: string;
  reason: string;
  created_at: Date;
}

export class PgRefundRepository implements RefundRepository {
  constructor(private readonly db: Database) {}

  async add(r: Refund): Promise<void> {
    await this.db.query(
      `INSERT INTO refunds (id, payment_id, order_id, method, amount_kopecks, currency, provider_refund_id, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.id, r.paymentId, r.orderId, r.method, r.amountKopecks, r.currency, r.providerRefundId, r.reason, r.createdAt],
    );
  }

  async listByPayment(paymentId: string): Promise<Refund[]> {
    if (!isUuid(paymentId)) return [];
    const rows = await this.db.query<RefundRow>('SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at', [paymentId]);
    return rows.map((r) =>
      Refund.restore({
        id: r.id,
        paymentId: r.payment_id,
        orderId: r.order_id,
        method: r.method,
        amountKopecks: Number(r.amount_kopecks),
        currency: r.currency,
        providerRefundId: r.provider_refund_id,
        reason: r.reason,
        createdAt: r.created_at,
      }),
    );
  }
}
