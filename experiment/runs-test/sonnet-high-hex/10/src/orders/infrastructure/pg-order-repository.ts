import { PgDatabase, isUuid } from '../../infrastructure/db/pg-database';
import { Currency } from '../../shared/kernel/money';
import { OrderRepository } from '../application/ports';
import { Order, OrderItem, OrderStatus } from '../domain/order';

interface OrderRow {
  id: string;
  user_id: string;
  status: OrderStatus;
  total_kopecks: number;
  subtotal_kopecks: number | null;
  discount_kopecks: number;
  discount_percent: number;
  promo_code: string | null;
  delivery_region: string | null;
  delivery_city: string | null;
  delivery_street: string | null;
  currency: Currency;
  created_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  assembly_started_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  paid_kopecks: number;
  refunded_kopecks: number;
  refund_ids: string[];
}

interface ItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: number;
  quantity: number;
  returned_quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: PgDatabase) {}

  async add(order: Order): Promise<void> {
    await this.db.query(
      `INSERT INTO orders (id, user_id, status, total_kopecks, currency, created_at, paid_at, delivered_at, cancelled_at, refund_ids,
                           assembly_started_at, cancellation_reason,
                           subtotal_kopecks, discount_kopecks, discount_percent, promo_code, paid_kopecks,
                           delivery_region, delivery_city, delivery_street)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [
        order.id,
        order.userId,
        order.status,
        order.totalKopecks,
        order.currency,
        order.createdAt,
        order.paidAt,
        order.deliveredAt,
        order.cancelledAt,
        [...order.refundIds],
        order.assemblyStartedAt,
        order.cancellationReason,
        order.subtotalKopecks,
        order.discountKopecks,
        order.discountPercent,
        order.promoCode,
        order.paidKopecks,
        order.deliveryAddress?.region ?? null,
        order.deliveryAddress?.city ?? null,
        order.deliveryAddress?.street ?? null,
      ],
    );
    const items = order.items;
    await this.db.query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity, position)
       SELECT $1, t.product_id, t.name, t.price, t.quantity, t.position - 1
         FROM unnest($2::uuid[], $3::text[], $4::bigint[], $5::int[])
              WITH ORDINALITY AS t(product_id, name, price, quantity, position)`,
      [
        order.id,
        items.map((i) => i.productId),
        items.map((i) => i.productName),
        items.map((i) => i.unitPriceKopecks),
        items.map((i) => i.quantity),
      ],
    );
  }

  async save(order: Order): Promise<void> {
    await this.db.query(
      `UPDATE orders
          SET status = $2, paid_at = $3, delivered_at = $4, cancelled_at = $5, refund_ids = $6,
              assembly_started_at = $7, cancellation_reason = $8, paid_kopecks = $9,
              refunded_kopecks = $10
        WHERE id = $1`,
      [
        order.id,
        order.status,
        order.paidAt,
        order.deliveredAt,
        order.cancelledAt,
        [...order.refundIds],
        order.assemblyStartedAt,
        order.cancellationReason,
        order.paidKopecks,
        order.refundedKopecks,
      ],
    );
    const returned = order.items.filter((item) => item.returnedQuantity > 0);
    if (returned.length > 0) {
      await this.db.query(
        `UPDATE order_items AS oi SET returned_quantity = t.returned
           FROM unnest($2::uuid[], $3::int[]) AS t(product_id, returned)
          WHERE oi.order_id = $1 AND oi.product_id = t.product_id`,
        [order.id, returned.map((i) => i.productId), returned.map((i) => i.returnedQuantity)],
      );
    }
  }

  async findById(id: string): Promise<Order | null> {
    return this.findOne(id, false);
  }

  async findByIdForUpdate(id: string): Promise<Order | null> {
    return this.findOne(id, true);
  }

  async findByUserId(userId: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id',
      [userId],
    );
    return this.hydrate(rows);
  }

  async findByRegion(region: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE delivery_region = $1 ORDER BY created_at DESC, id',
      [region],
    );
    return this.hydrate(rows);
  }

  private async findOne(id: string, lock: boolean): Promise<Order | null> {
    if (!isUuid(id)) {
      return null;
    }
    const { rows } = await this.db.query<OrderRow>(
      `SELECT * FROM orders WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return (await this.hydrate(rows))[0] ?? null;
  }

  private async hydrate(rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) {
      return [];
    }
    const { rows: itemRows } = await this.db.query<ItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, position',
      [rows.map((r) => r.id)],
    );
    const byOrder = new Map<string, OrderItem[]>();
    for (const item of itemRows) {
      const list = byOrder.get(item.order_id) ?? [];
      list.push({
        productId: item.product_id,
        productName: item.product_name,
        unitPriceKopecks: item.unit_price_kopecks,
        quantity: item.quantity,
        returnedQuantity: item.returned_quantity,
      });
      byOrder.set(item.order_id, list);
    }
    return rows.map((row) =>
      Order.restore({
        id: row.id,
        userId: row.user_id,
        items: byOrder.get(row.id) ?? [],
        subtotalKopecks: row.subtotal_kopecks ?? row.total_kopecks,
        discountKopecks: row.discount_kopecks,
        discountPercent: row.discount_percent,
        promoCode: row.promo_code,
        deliveryAddress: row.delivery_region
          ? { region: row.delivery_region, city: row.delivery_city ?? '', street: row.delivery_street ?? '' }
          : null,
        totalKopecks: row.total_kopecks,
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at,
        paidAt: row.paid_at,
        deliveredAt: row.delivered_at,
        assemblyStartedAt: row.assembly_started_at,
        cancelledAt: row.cancelled_at,
        cancellationReason: row.cancellation_reason,
        refundIds: row.refund_ids,
        paidKopecks: row.paid_kopecks,
        refundedKopecks: row.refunded_kopecks,
      }),
    );
  }
}
