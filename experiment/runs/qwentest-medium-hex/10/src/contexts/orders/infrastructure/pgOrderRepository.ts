import { Currency } from '../../../shared/currency';
import { Database } from '../../../infrastructure/db';
import { Order, OrderItem, OrderStatus } from '../domain/order';
import { OrderRepository } from '../application/ports';

interface OrderRow {
  id: string;
  user_id: string;
  status: OrderStatus;
  total_kopecks: string;
  discount_kopecks: string;
  promo_code: string | null;
  currency: Currency;
  delivery_region: string;
  assembly_started: boolean;
  created_at: Date;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  price_kopecks: string;
  quantity: number;
  refunded_quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  async create(order: Order): Promise<void> {
    await this.db.query(
      'INSERT INTO orders (id, user_id, status, total_kopecks, discount_kopecks, promo_code, currency, delivery_region, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        order.id,
        order.userId,
        order.status,
        order.totalKopecks,
        order.discountKopecks,
        order.promoCode,
        order.currency,
        order.deliveryRegion,
        order.createdAt,
      ],
    );
    for (const item of order.items) {
      await this.db.query(
        `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity, refunded_quantity)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [order.id, item.productId, item.productName, item.priceKopecks, item.quantity, item.refundedQuantity],
      );
    }
  }

  async findById(id: string): Promise<Order | null> {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    if (!rows[0]) return null;
    const items = await this.loadItems([id]);
    return this.toOrder(rows[0], items.get(id) ?? []);
  }

  async findByIdForUpdate(id: string): Promise<Order | null> {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [
      id,
    ]);
    if (!rows[0]) return null;
    const items = await this.loadItems([id]);
    return this.toOrder(rows[0], items.get(id) ?? []);
  }

  async listByUser(userId: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id',
      [userId],
    );
    return this.hydrate(rows);
  }

  async listByRegion(region: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE delivery_region = $1 ORDER BY created_at DESC, id',
      [region],
    );
    return this.hydrate(rows);
  }

  async updateStatus(id: string, from: OrderStatus, to: OrderStatus): Promise<boolean> {
    const { rowCount } = await this.db.query(
      'UPDATE orders SET status = $3 WHERE id = $1 AND status = $2',
      [id, from, to],
    );
    return rowCount === 1;
  }

  async addRefundedQuantities(orderId: string, items: { productId: string; quantity: number }[]): Promise<void> {
    for (const item of items) {
      await this.db.query(
        'UPDATE order_items SET refunded_quantity = refunded_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [orderId, item.productId, item.quantity],
      );
    }
  }

  async markAssemblyStarted(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE orders SET assembly_started = true
       WHERE id = $1 AND assembly_started = false AND status IN ('pending', 'paid')`,
      [id],
    );
    return rowCount === 1;
  }

  private async hydrate(rows: OrderRow[]): Promise<Order[]> {
    const items = await this.loadItems(rows.map((r) => r.id));
    return rows.map((row) => this.toOrder(row, items.get(row.id) ?? []));
  }

  private async loadItems(orderIds: string[]): Promise<Map<string, OrderItem[]>> {
    const result = new Map<string, OrderItem[]>();
    if (orderIds.length === 0) return result;
    const { rows } = await this.db.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY product_id',
      [orderIds],
    );
    for (const row of rows) {
      const list = result.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        productName: row.product_name,
        priceKopecks: Number(row.price_kopecks),
        quantity: row.quantity,
        refundedQuantity: row.refunded_quantity,
      });
      result.set(row.order_id, list);
    }
    return result;
  }

  private toOrder(row: OrderRow, items: OrderItem[]): Order {
    return {
      id: row.id,
      userId: row.user_id,
      items,
      totalKopecks: Number(row.total_kopecks),
      discountKopecks: Number(row.discount_kopecks),
      promoCode: row.promo_code,
      currency: row.currency,
      deliveryRegion: row.delivery_region,
      status: row.status,
      assemblyStarted: row.assembly_started,
      createdAt: row.created_at,
    };
  }
}
