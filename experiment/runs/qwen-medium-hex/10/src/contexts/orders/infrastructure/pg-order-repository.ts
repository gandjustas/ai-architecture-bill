import { Pool } from 'pg';
import { Currency } from '../../../shared/domain/money';
import { Order, OrderItem, OrderStatus } from '../domain/order';
import { ReturnItem } from '../domain/returns';
import { OrderRepository } from '../application/ports/order-repository';

type OrderRow = {
  id: string;
  user_id: string;
  delivery_region: string;
  delivery_city: string;
  delivery_street: string;
  status: string;
  subtotal_kopecks: string;
  discount_kopecks: string;
  promo_code: string | null;
  total_kopecks: string;
  currency: string;
  assembly_started: boolean;
  created_at: Date;
};

type OrderItemRow = {
  order_id: string;
  product_id: string;
  product_name: string;
  price_kopecks: string;
  quantity: number;
};

function toDomain(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    userId: row.user_id,
    items,
    deliveryAddress: {
      region: row.delivery_region,
      city: row.delivery_city,
      street: row.delivery_street,
    },
    subtotalKopecks: Number(row.subtotal_kopecks),
    discountKopecks: Number(row.discount_kopecks),
    promoCode: row.promo_code,
    totalKopecks: Number(row.total_kopecks),
    currency: row.currency as Currency,
    status: row.status as OrderStatus,
    assemblyStarted: row.assembly_started,
    createdAt: row.created_at,
  };
}

function toItem(row: OrderItemRow): OrderItem {
  return {
    productId: row.product_id,
    productName: row.product_name,
    priceKopecks: Number(row.price_kopecks),
    quantity: row.quantity,
  };
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  async add(order: Order): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO orders
           (id, user_id, delivery_region, delivery_city, delivery_street, status, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency, assembly_started, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          order.id,
          order.userId,
          order.deliveryAddress.region,
          order.deliveryAddress.city,
          order.deliveryAddress.street,
          order.status,
          order.subtotalKopecks,
          order.discountKopecks,
          order.promoCode,
          order.totalKopecks,
          order.currency,
          order.assemblyStarted,
          order.createdAt,
        ]
      );
      for (const item of order.items) {
        await client.query(
          'INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity) VALUES ($1, $2, $3, $4, $5)',
          [order.id, item.productId, item.productName, item.priceKopecks, item.quantity]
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
    const { rows } = await this.pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = rows[0];
    if (!order) {
      return null;
    }
    const items = await this.itemsFor([order.id]);
    return toDomain(order, items.get(order.id) ?? []);
  }

  async listByUser(userId: string): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return this.withItems(rows);
  }

  async listByRegion(region: string): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      'SELECT * FROM orders WHERE delivery_region = $1 ORDER BY created_at DESC',
      [region]
    );
    return this.withItems(rows);
  }

  async updateStatus(orderId: string, expected: OrderStatus, next: OrderStatus): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'UPDATE orders SET status = $3 WHERE id = $1 AND status = $2',
      [orderId, expected, next]
    );
    return (rowCount ?? 0) > 0;
  }

  async startAssembly(orderId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE orders SET assembly_started = true
       WHERE id = $1 AND assembly_started = false AND status IN ('pending_payment', 'paid')`,
      [orderId]
    );
    return (rowCount ?? 0) > 0;
  }

  async listReturnedItems(orderId: string): Promise<ReturnItem[]> {
    const { rows } = await this.pool.query<{ product_id: string; quantity: number }>(
      'SELECT product_id, quantity FROM order_returned_items WHERE order_id = $1',
      [orderId]
    );
    return rows.map((row) => ({ productId: row.product_id, quantity: row.quantity }));
  }

  async addReturnedItems(orderId: string, items: ReturnItem[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        await client.query(
          `INSERT INTO order_returned_items (order_id, product_id, quantity) VALUES ($1, $2, $3)
           ON CONFLICT (order_id, product_id)
           DO UPDATE SET quantity = order_returned_items.quantity + EXCLUDED.quantity`,
          [orderId, item.productId, item.quantity]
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

  private async withItems(rows: OrderRow[]): Promise<Order[]> {
    const items = await this.itemsFor(rows.map((row) => row.id));
    return rows.map((row) => toDomain(row, items.get(row.id) ?? []));
  }

  private async itemsFor(orderIds: string[]): Promise<Map<string, OrderItem[]>> {
    const result = new Map<string, OrderItem[]>();
    if (orderIds.length === 0) {
      return result;
    }
    const { rows } = await this.pool.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])',
      [orderIds]
    );
    for (const row of rows) {
      const list = result.get(row.order_id) ?? [];
      list.push(toItem(row));
      result.set(row.order_id, list);
    }
    return result;
  }
}
