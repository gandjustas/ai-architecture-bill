import { Pool, PoolClient } from 'pg';
import { Order, OrderSnapshot, OrderItemSnapshot, OrderStatus } from '../../../contexts/orders/domain/order';
import { OrderRepository } from '../../../contexts/orders/application/ports';
import { Currency } from '../../../shared/currency';
import { Region } from '../../../shared/region';

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  subtotal_kopecks: string;
  discount_kopecks: string;
  promo_code: string | null;
  total_kopecks: string;
  currency: string;
  delivery_region: string;
  assembly_started: boolean;
  refunded_items: Record<string, number>;
  refunded_kopecks: string;
  created_at: Date;
  updated_at: Date;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  name: string;
  price_kopecks: string;
  quantity: number;
}

function toSnapshot(row: OrderRow, items: OrderItemSnapshot[]): OrderSnapshot {
  return {
    id: row.id,
    userId: row.user_id,
    items,
    status: row.status as OrderStatus,
    currency: row.currency as Currency,
    deliveryRegion: row.delivery_region,
    subtotalKopecks: Number(row.subtotal_kopecks),
    discountKopecks: Number(row.discount_kopecks),
    promoCode: row.promo_code,
    totalKopecks: Number(row.total_kopecks),
    assemblyStarted: row.assembly_started,
    refundedQuantities: row.refunded_items ?? {},
    refundedKopecks: Number(row.refunded_kopecks),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Infrastructure: реализация порта OrderRepository поверх PostgreSQL. */
export class PgOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  async save(order: Order): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO orders (id, user_id, status, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency, delivery_region, assembly_started, refunded_items, refunded_kopecks, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           total_kopecks = EXCLUDED.total_kopecks,
           assembly_started = EXCLUDED.assembly_started,
           refunded_items = EXCLUDED.refunded_items,
           refunded_kopecks = EXCLUDED.refunded_kopecks,
           updated_at = EXCLUDED.updated_at`,
        [
          order.id,
          order.userId,
          order.status,
          order.subtotalKopecks,
          order.discountKopecks,
          order.promoCode,
          order.totalKopecks,
          order.currency,
          order.deliveryRegion,
          order.assemblyStarted,
          JSON.stringify(order.refundedQuantities),
          order.totalRefundedKopecks,
          order.createdAt,
          order.updatedAt,
        ]
      );
      // Простой способ обновить позиции: полная замена в транзакции.
      await client.query('DELETE FROM order_items WHERE order_id = $1', [order.id]);
      for (const item of order.items) {
        await client.query(
          `INSERT INTO order_items (id, order_id, product_id, name, price_kopecks, quantity)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
          [order.id, item.productId, item.name, item.priceKopecks, item.quantity]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async findById(id: string): Promise<Order | null> {
    const order = await this.loadOne('SELECT * FROM orders WHERE id = $1', [id]);
    return order;
  }

  async findByUserId(userId: string): Promise<Order[]> {
    return this.loadMany('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [
      userId,
    ]);
  }

  async findAll(): Promise<Order[]> {
    return this.loadMany('SELECT * FROM orders ORDER BY created_at DESC', []);
  }

  private async loadOne(sql: string, params: unknown[]): Promise<Order | null> {
    const orders = await this.loadMany(sql, params);
    return orders[0] ?? null;
  }

  private async loadMany(sql: string, params: unknown[]): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(sql, params);
    if (rows.length === 0) return [];

    const ids = rows.map((r) => r.id);
    const itemsResult = await this.pool.query<OrderItemRow>(
      `SELECT order_id, product_id, name, price_kopecks, quantity
       FROM order_items WHERE order_id = ANY($1::uuid[])`,
      [ids]
    );
    const itemsByOrder = new Map<string, OrderItemSnapshot[]>();
    for (const row of itemsResult.rows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        name: row.name,
        priceKopecks: Number(row.price_kopecks),
        quantity: row.quantity,
      });
      itemsByOrder.set(row.order_id, list);
    }

    return rows.map((row) => Order.restore(toSnapshot(row, itemsByOrder.get(row.id) ?? [])));
  }
}
