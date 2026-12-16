import { Pool } from 'pg';
import { Currency } from '../../../shared/domain/money';
import { DeliveryAddress } from '../../domain/delivery-address';
import { Order, OrderItem, OrderStatus } from '../../domain/order';
import { OrderRepository } from '../../domain/order-repository';

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  currency: string;
  delivery_region: string;
  delivery_address: string | null;
  total_minor: string | number;
  discount_minor: string | number;
  refunded_minor: string | number;
  promo_code: string | null;
  packing_started: boolean;
  cancel_reason: string | null;
  created_at: Date;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  title: string;
  unit_price_minor: string | number;
  quantity: number;
  refunded_quantity: number;
}

/** Adapter: PostgreSQL implementation of the OrderRepository port. */
export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  async save(order: Order): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO orders.orders
           (id, user_id, status, currency, delivery_region, delivery_address, total_minor,
            discount_minor, refunded_minor, promo_code, packing_started, cancel_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           total_minor = EXCLUDED.total_minor,
           discount_minor = EXCLUDED.discount_minor,
           refunded_minor = EXCLUDED.refunded_minor,
           promo_code = EXCLUDED.promo_code,
           packing_started = EXCLUDED.packing_started,
           cancel_reason = EXCLUDED.cancel_reason`,
        [
          order.id,
          order.userId,
          order.status,
          order.currency,
          order.deliveryRegion,
          order.deliveryAddress.details,
          order.totalMinor,
          order.discountMinor,
          order.refundedMinor,
          order.promoCode,
          order.packingStarted,
          order.cancellationReason,
          order.createdAt,
        ],
      );
      await client.query('DELETE FROM orders.order_items WHERE order_id = $1', [order.id]);
      let position = 0;
      for (const item of order.items) {
        position += 1;
        await client.query(
          `INSERT INTO orders.order_items (order_id, position, product_id, title, unit_price_minor, quantity, refunded_quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [order.id, position, item.productId, item.title, item.unitPriceMinor, item.quantity, item.refundedQuantity],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async findById(orderId: string): Promise<Order | null> {
    const result = await this.pool.query<OrderRow>(
      `SELECT id, user_id, status, currency, delivery_region, delivery_address, total_minor,
              discount_minor, refunded_minor, promo_code, packing_started, cancel_reason, created_at
       FROM orders.orders WHERE id = $1`,
      [orderId],
    );
    if (result.rows.length === 0) {
      return null;
    }
    const orders = await this.hydrate(result.rows);
    return orders[0] ?? null;
  }

  async listByUser(userId: string, limit: number, offset: number): Promise<Order[]> {
    const result = await this.pool.query<OrderRow>(
      `SELECT id, user_id, status, currency, delivery_region, delivery_address, total_minor,
              discount_minor, refunded_minor, promo_code, packing_started, cancel_reason, created_at
       FROM orders.orders
       WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );
    return this.hydrate(result.rows);
  }

  async listByRegion(region: string, limit: number, offset: number): Promise<Order[]> {
    const result = await this.pool.query<OrderRow>(
      `SELECT id, user_id, status, currency, delivery_region, delivery_address, total_minor,
              discount_minor, refunded_minor, promo_code, packing_started, cancel_reason, created_at
       FROM orders.orders
       WHERE delivery_region = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
      [region, limit, offset],
    );
    return this.hydrate(result.rows);
  }

  async listByUserInRegion(
    userId: string,
    region: string,
    limit: number,
    offset: number,
  ): Promise<Order[]> {
    const result = await this.pool.query<OrderRow>(
      `SELECT id, user_id, status, currency, delivery_region, delivery_address, total_minor,
              discount_minor, refunded_minor, promo_code, packing_started, cancel_reason, created_at
       FROM orders.orders
       WHERE user_id = $1 AND delivery_region = $2 ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`,
      [userId, region, limit, offset],
    );
    return this.hydrate(result.rows);
  }

  private async hydrate(rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((row) => row.id);
    const itemsResult = await this.pool.query<OrderItemRow>(
      `SELECT order_id, product_id, title, unit_price_minor, quantity, refunded_quantity
       FROM orders.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, position`,
      [ids],
    );
    const itemsByOrder = new Map<string, OrderItem[]>();
    for (const row of itemsResult.rows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push(
        new OrderItem(
          row.product_id,
          row.title,
          Number(row.unit_price_minor),
          Number(row.quantity),
          Number(row.refunded_quantity),
        ),
      );
      itemsByOrder.set(row.order_id, list);
    }
    return rows.map((row) =>
      Order.rehydrate({
        id: row.id,
        userId: row.user_id,
        status: row.status as OrderStatus,
        currency: row.currency as Currency,
        deliveryAddress: DeliveryAddress.rehydrate(
          row.delivery_region,
          row.delivery_address ?? '',
        ),
        items: itemsByOrder.get(row.id) ?? [],
        totalMinor: Number(row.total_minor),
        discountMinor: Number(row.discount_minor),
        refundedMinor: Number(row.refunded_minor),
        promoCode: row.promo_code,
        packingStarted: row.packing_started,
        cancellationReason: row.cancel_reason,
        createdAt: new Date(row.created_at),
      }),
    );
  }
}
