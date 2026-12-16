import { randomUUID } from 'node:crypto';
import { OrderPaymentApi } from '../../orders/application/order-payment-api';
import { Actor } from '../../shared/domain/actor';
import { Database } from '../../shared/infrastructure/database';
import { CardPaymentGateway, ChargeResult, OrdersPort } from '../application/ports';
import { CardDetails, Payment, PaymentMethod, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../domain/payment-repository';

/** Card numbers that the stub gateway declines (all others are approved). */
export const STUB_DECLINED_CARDS = new Set(['4000000000000002']);

/** Card gateway stub: approves every card except the well-known "declined" test card. */
export class StubCardGateway implements CardPaymentGateway {
  async charge(_amountKopecks: number, card: CardDetails, _reference: string): Promise<ChargeResult> {
    if (STUB_DECLINED_CARDS.has(card.number)) return { approved: false, reason: 'card declined by issuer' };
    return { approved: true, transactionId: `stub_${randomUUID()}` };
  }
}

/** Adapts the orders context's published API to the payments port. */
export class OrdersAdapter implements OrdersPort {
  constructor(private readonly orders: OrderPaymentApi) {}

  getPayableOrder(orderId: string, actor: Actor) {
    return this.orders.getPayableOrder(orderId, actor);
  }

  markOrderPaid(orderId: string) {
    return this.orders.markOrderPaid(orderId);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PaymentRow {
  id: string;
  order_id: string;
  method: PaymentMethod;
  amount_kopecks: string;
  status: PaymentStatus;
  card_last4: string | null;
  provider_reference: string | null;
  approval_url: string | null;
  gateway_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

const toDomain = (r: PaymentRow) =>
  Payment.restore({
    id: r.id,
    orderId: r.order_id,
    method: r.method,
    amountKopecks: Number(r.amount_kopecks),
    status: r.status,
    cardLast4: r.card_last4,
    providerReference: r.provider_reference,
    approvalUrl: r.approval_url,
    transactionId: r.gateway_transaction_id,
    failureReason: r.failure_reason,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  });

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async save(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, method, amount_kopecks, status, card_last4, provider_reference,
         approval_url, gateway_transaction_id, failure_reason, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
         gateway_transaction_id = EXCLUDED.gateway_transaction_id,
         failure_reason = EXCLUDED.failure_reason, updated_at = EXCLUDED.updated_at`,
      [
        p.id,
        p.orderId,
        p.method,
        p.amountKopecks,
        p.status,
        p.cardLast4,
        p.providerReference,
        p.approvalUrl,
        p.transactionId,
        p.failureReason,
        p.createdAt,
        p.updatedAt,
      ],
    );
  }

  findById(id: string): Promise<Payment | null> {
    return this.findOne(id, '');
  }

  findByIdForUpdate(id: string): Promise<Payment | null> {
    return this.findOne(id, 'FOR UPDATE');
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    if (!UUID_RE.test(orderId)) return [];
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at', [orderId]);
    return rows.map(toDomain);
  }

  private async findOne(id: string, lock: string): Promise<Payment | null> {
    if (!UUID_RE.test(id)) return null;
    const { rows } = await this.db.query<PaymentRow>(`SELECT * FROM payments WHERE id = $1 ${lock}`, [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }
}
