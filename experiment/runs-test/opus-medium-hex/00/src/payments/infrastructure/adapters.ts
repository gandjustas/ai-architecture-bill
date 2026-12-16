import { randomUUID } from 'node:crypto';
import { OrderPaymentApi } from '../../orders/application/order-payment-api';
import { Actor } from '../../shared/domain/actor';
import { Database } from '../../shared/infrastructure/database';
import { ChargeResult, OrdersPort, PaymentGateway } from '../application/ports';
import { CardDetails, Payment, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../domain/payment-repository';

/** Card numbers that the stub gateway declines (all others are approved). */
export const STUB_DECLINED_CARDS = new Set(['4000000000000002']);

/** Payment gateway stub: approves every card except the well-known "declined" test card. */
export class StubPaymentGateway implements PaymentGateway {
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

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string;
  status: PaymentStatus;
  card_last4: string;
  gateway_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async save(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, amount_kopecks, status, card_last4, gateway_transaction_id, failure_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
      [p.id, p.orderId, p.amountKopecks, p.status, p.cardLast4, p.gatewayTransactionId, p.failureReason, p.createdAt],
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at', [orderId]);
    return rows.map((r) =>
      Payment.restore({
        id: r.id,
        orderId: r.order_id,
        amountKopecks: Number(r.amount_kopecks),
        status: r.status,
        cardLast4: r.card_last4,
        gatewayTransactionId: r.gateway_transaction_id,
        failureReason: r.failure_reason,
        createdAt: new Date(r.created_at),
      }),
    );
  }
}
