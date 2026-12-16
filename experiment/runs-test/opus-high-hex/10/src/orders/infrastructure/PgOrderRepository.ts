import type { Currency } from '../../shared/domain/money';
import type { Region } from '../../shared/domain/region';
import { type Database, isUuid } from '../../shared/infrastructure/Database';
import { Order, type OrderLine, type OrderPayment, type OrderRefund, type OrderReturn, type OrderStatus } from '../domain/Order';
import type { DiscountKind } from '../domain/pricing';
import type { OrderRepository } from '../domain/repositories';

interface OrderRow {
  id: string;
  customer_id: string;
  currency: Currency;
  status: OrderStatus;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  assembly_started_at: Date | null;
  cancellation_reason: string | null;
  discount_kind: DiscountKind | null;
  discount_percent: number | null;
  discount_kopecks: string;
  promo_code: string | null;
  delivery_region: Region | null;
  delivery_city: string | null;
  delivery_street: string | null;
  delivery_postal_code: string | null;
}

interface OrderPaymentRow {
  order_id: string;
  payment_id: string;
  amount_kopecks: string;
  paid_at: Date;
}

interface OrderRefundRow {
  order_id: string;
  refund_id: string;
  payment_id: string;
  amount_kopecks: string;
  return_id: string | null;
}

interface OrderReturnRow {
  order_id: string;
  return_id: string;
  amount_kopecks: string;
  reason: string;
  created_at: Date;
}

interface OrderReturnItemRow {
  order_id: string;
  return_id: string;
  product_id: string;
  quantity: number;
}

function groupBy<T extends { order_id: string }, R>(rows: T[], map: (row: T) => R): Map<string, R[]> {
  const result = new Map<string, R[]>();
  for (const row of rows) {
    const list = result.get(row.order_id) ?? [];
    list.push(map(row));
    result.set(row.order_id, list);
  }
  return result;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: string;
  quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Order | null> {
    if (!isUuid(id)) return null;
    const [order] = await this.load('SELECT * FROM orders WHERE id = $1', [id]);
    return order ?? null;
  }

  async findByIdForUpdate(id: string): Promise<Order | null> {
    if (!isUuid(id)) return null;
    const [order] = await this.load('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
    return order ?? null;
  }

  listVisible(filter: { customerId: string; region: Region | null }): Promise<Order[]> {
    if (filter.region === null) {
      return this.load('SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC, id', [filter.customerId]);
    }
    return this.load(
      'SELECT * FROM orders WHERE customer_id = $1 OR delivery_region = $2 ORDER BY created_at DESC, id',
      [filter.customerId, filter.region],
    );
  }

  async save(order: Order): Promise<void> {
    await this.db.transaction(async () => {
      const inserted = await this.db.query<{ inserted: boolean; id: string }>(
        `INSERT INTO orders (id, customer_id, currency, status, total_kopecks, paid_kopecks, created_at, updated_at, paid_at,
                             delivered_at, cancelled_at, assembly_started_at, cancellation_reason,
                             subtotal_kopecks, discount_kopecks, discount_kind, discount_percent, promo_code,
                             delivery_region, delivery_city, delivery_street, delivery_postal_code, refunded_kopecks)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           paid_kopecks = EXCLUDED.paid_kopecks,
           refunded_kopecks = EXCLUDED.refunded_kopecks,
           updated_at = EXCLUDED.updated_at,
           paid_at = EXCLUDED.paid_at,
           delivered_at = EXCLUDED.delivered_at,
           cancelled_at = EXCLUDED.cancelled_at,
           assembly_started_at = EXCLUDED.assembly_started_at,
           cancellation_reason = EXCLUDED.cancellation_reason
         RETURNING (xmax = 0) AS inserted, id`,
        [
          order.id, order.customerId, order.currency, order.status, order.totalKopecks, order.paidKopecks,
          order.createdAt, order.updatedAt, order.paidAt, order.deliveredAt, order.cancelledAt,
          order.assemblyStartedAt, order.cancellationReason,
          order.subtotalKopecks, order.discountKopecks, order.discount?.kind ?? null, order.discount?.percent ?? null,
          order.discount?.promoCode ?? null,
          order.deliveryAddress?.region ?? null, order.deliveryAddress?.city ?? null,
          order.deliveryAddress?.street ?? null, order.deliveryAddress?.postalCode ?? null, order.refundedKopecks,
        ],
      );
      // Строки заказа неизменяемы: пишем их только при создании.
      if (inserted[0]?.inserted) {
        for (const line of order.lines) {
          await this.db.query(
            `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
             VALUES ($1, $2, $3, $4, $5)`,
            [order.id, line.productId, line.productName, line.unitPriceKopecks, line.quantity],
          );
        }
      }
      // Платежи и возвраты только добавляются — уже записанные не меняются.
      for (const payment of order.payments) {
        await this.db.query(
          `INSERT INTO order_payments (order_id, payment_id, amount_kopecks, paid_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (order_id, payment_id) DO NOTHING`,
          [order.id, payment.paymentId, payment.amountKopecks, payment.paidAt],
        );
      }
      // Возвраты позиций тоже только добавляются; их строки пишем до возвратов денег (на них ссылается order_refunds).
      for (const ret of order.returns) {
        const created = await this.db.query(
          `INSERT INTO order_returns (order_id, return_id, amount_kopecks, reason, created_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (order_id, return_id) DO NOTHING RETURNING return_id`,
          [order.id, ret.returnId, ret.amountKopecks, ret.reason, ret.createdAt],
        );
        if (created.length === 0) continue;
        for (const item of ret.items) {
          await this.db.query(
            'INSERT INTO order_return_items (order_id, return_id, product_id, quantity) VALUES ($1, $2, $3, $4)',
            [order.id, ret.returnId, item.productId, item.quantity],
          );
        }
      }
      for (const refund of order.refunds) {
        await this.db.query(
          `INSERT INTO order_refunds (order_id, refund_id, payment_id, amount_kopecks, return_id) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (order_id, refund_id) DO NOTHING`,
          [order.id, refund.refundId, refund.paymentId, refund.amountKopecks, refund.returnId],
        );
      }
    });
  }

  private async load(sql: string, params: unknown[] = []): Promise<Order[]> {
    const rows = await this.db.query<OrderRow>(sql, params);
    if (rows.length === 0) return [];
    const items = await this.db.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_name, product_id',
      [rows.map((r) => r.id)],
    );
    const ids = rows.map((r) => r.id);
    const paymentsByOrder = groupBy(
      await this.db.query<OrderPaymentRow>(
        'SELECT * FROM order_payments WHERE order_id = ANY($1::uuid[]) ORDER BY paid_at, payment_id',
        [ids],
      ),
      (p): OrderPayment => ({ paymentId: p.payment_id, amountKopecks: Number(p.amount_kopecks), paidAt: p.paid_at }),
    );
    const refundsByOrder = groupBy(
      await this.db.query<OrderRefundRow>('SELECT * FROM order_refunds WHERE order_id = ANY($1::uuid[]) ORDER BY return_id NULLS LAST, refund_id', [ids]),
      (r): OrderRefund => ({
        refundId: r.refund_id,
        paymentId: r.payment_id,
        amountKopecks: Number(r.amount_kopecks),
        returnId: r.return_id,
      }),
    );
    const returnItems = groupBy(
      await this.db.query<OrderReturnItemRow>(
        'SELECT * FROM order_return_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_id',
        [ids],
      ),
      (i) => i,
    );
    const returnsByOrder = groupBy(
      await this.db.query<OrderReturnRow>(
        'SELECT * FROM order_returns WHERE order_id = ANY($1::uuid[]) ORDER BY created_at, return_id',
        [ids],
      ),
      (r): OrderReturn => ({
        returnId: r.return_id,
        items: (returnItems.get(r.order_id) ?? [])
          .filter((i) => i.return_id === r.return_id)
          .map((i) => ({ productId: i.product_id, quantity: i.quantity })),
        amountKopecks: Number(r.amount_kopecks),
        reason: r.reason,
        createdAt: r.created_at,
      }),
    );
    const linesByOrder = new Map<string, OrderLine[]>();
    for (const item of items) {
      const lines = linesByOrder.get(item.order_id) ?? [];
      lines.push({
        productId: item.product_id,
        productName: item.product_name,
        unitPriceKopecks: Number(item.unit_price_kopecks),
        quantity: item.quantity,
      });
      linesByOrder.set(item.order_id, lines);
    }
    return rows.map((r) =>
      Order.restore({
        id: r.id,
        customerId: r.customer_id,
        currency: r.currency,
        lines: linesByOrder.get(r.id) ?? [],
        status: r.status,
        payments: paymentsByOrder.get(r.id) ?? [],
        refunds: refundsByOrder.get(r.id) ?? [],
        returns: returnsByOrder.get(r.id) ?? [],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        paidAt: r.paid_at,
        deliveredAt: r.delivered_at,
        cancelledAt: r.cancelled_at,
        assemblyStartedAt: r.assembly_started_at,
        cancellationReason: r.cancellation_reason,
        discount: r.discount_kind
          ? {
              kind: r.discount_kind,
              percent: Number(r.discount_percent),
              amountKopecks: Number(r.discount_kopecks),
              promoCode: r.promo_code,
            }
          : null,
        deliveryAddress:
          r.delivery_region && r.delivery_city && r.delivery_street
            ? { region: r.delivery_region, city: r.delivery_city, street: r.delivery_street, postalCode: r.delivery_postal_code }
            : null,
      }),
    );
  }
}
