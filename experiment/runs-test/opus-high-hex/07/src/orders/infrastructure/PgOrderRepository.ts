import type { Currency } from '../../shared/domain/money';
import { type Database, isUuid } from '../../shared/infrastructure/Database';
import { Order, type OrderLine, type OrderStatus } from '../domain/Order';
import type { DiscountKind } from '../domain/pricing';
import type { OrderRepository } from '../domain/repositories';

interface OrderRow {
  id: string;
  customer_id: string;
  currency: Currency;
  status: OrderStatus;
  payment_id: string | null;
  refund_id: string | null;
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

  listByCustomer(customerId: string): Promise<Order[]> {
    return this.load('SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC, id', [customerId]);
  }

  listAll(): Promise<Order[]> {
    return this.load('SELECT * FROM orders ORDER BY created_at DESC, id');
  }

  async save(order: Order): Promise<void> {
    await this.db.transaction(async () => {
      const inserted = await this.db.query<{ inserted: boolean; id: string }>(
        `INSERT INTO orders (id, customer_id, currency, status, total_kopecks, payment_id, refund_id, created_at, updated_at, paid_at,
                             delivered_at, cancelled_at, assembly_started_at, cancellation_reason,
                             subtotal_kopecks, discount_kopecks, discount_kind, discount_percent, promo_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           payment_id = EXCLUDED.payment_id,
           refund_id = EXCLUDED.refund_id,
           updated_at = EXCLUDED.updated_at,
           paid_at = EXCLUDED.paid_at,
           delivered_at = EXCLUDED.delivered_at,
           cancelled_at = EXCLUDED.cancelled_at,
           assembly_started_at = EXCLUDED.assembly_started_at,
           cancellation_reason = EXCLUDED.cancellation_reason
         RETURNING (xmax = 0) AS inserted, id`,
        [
          order.id, order.customerId, order.currency, order.status, order.totalKopecks, order.paymentId, order.refundId,
          order.createdAt, order.updatedAt, order.paidAt, order.deliveredAt, order.cancelledAt,
          order.assemblyStartedAt, order.cancellationReason,
          order.subtotalKopecks, order.discountKopecks, order.discount?.kind ?? null, order.discount?.percent ?? null,
          order.discount?.promoCode ?? null,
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
    });
  }

  private async load(sql: string, params: unknown[] = []): Promise<Order[]> {
    const rows = await this.db.query<OrderRow>(sql, params);
    if (rows.length === 0) return [];
    const items = await this.db.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_name, product_id',
      [rows.map((r) => r.id)],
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
        paymentId: r.payment_id,
        refundId: r.refund_id,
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
      }),
    );
  }
}
