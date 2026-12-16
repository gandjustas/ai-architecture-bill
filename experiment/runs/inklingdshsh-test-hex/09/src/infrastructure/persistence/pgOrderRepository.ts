import type { Pool } from 'pg';
import type {
  CreateOrderInput,
  OrdersRepository,
} from '../../contexts/orders/ports/orderRepository.js';
import type { Order, OrderItem, OrderStatus } from '../../contexts/orders/domain/order.js';
import type { Currency } from '../../shared/currency.js';
import type { TransactionHandle } from '../../shared/transaction.js';

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  total_kopecks: string | number;
  subtotal_kopecks: string | number;
  discount_kopecks: string | number;
  promo_code: string | null;
  currency: string;
  created_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  assembly_started_at: Date | null;
  delivery_region: string | null;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  quantity: number;
  price_kopecks: string | number;
}

function rowToItem(row: OrderItemRow): OrderItem {
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    quantity: row.quantity,
    priceKopecks: Number(row.price_kopecks),
  };
}

function rowToOrder(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status as OrderStatus,
    subtotalKopecks: Number(row.subtotal_kopecks),
    discountKopecks: Number(row.discount_kopecks),
    promoCode: row.promo_code,
    totalKopecks: Number(row.total_kopecks),
    currency: row.currency as Currency,
    items,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    deliveredAt: row.delivered_at,
    cancelledAt: row.cancelled_at,
    assemblyStartedAt: row.assembly_started_at,
    deliveryRegion: row.delivery_region,
  };
}

export class PgOrdersRepository implements OrdersRepository {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  private async loadItems(orderIds: string[], tx?: TransactionHandle): Promise<Map<string, OrderItem[]>> {
    const map = new Map<string, OrderItem[]>();
    if (orderIds.length === 0) return map;
    const res = await this.exec(tx).query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, created_at ASC',
      [orderIds],
    );
    for (const row of res.rows) {
      const list = map.get(row.order_id) ?? [];
      list.push(rowToItem(row));
      map.set(row.order_id, list);
    }
    return map;
  }

  async createWithItems(input: CreateOrderInput, exec?: TransactionHandle): Promise<Order> {
    const total = input.subtotalKopecks - input.discountKopecks;
    const orderRes = await this.exec(exec).query<OrderRow>(
      `INSERT INTO orders (user_id, status, total_kopecks, subtotal_kopecks, discount_kopecks, promo_code, currency, delivery_region)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [input.userId, 'pending_payment', total, input.subtotalKopecks, input.discountKopecks, input.promoCode, input.currency, input.deliveryRegion],
    );
    const orderRow = orderRes.rows[0];
    if (!orderRow) throw new Error('failed to create order');

    for (const item of input.items) {
      await this.exec(exec).query(
        'INSERT INTO order_items (order_id, product_id, quantity, price_kopecks) VALUES ($1, $2, $3, $4)',
        [orderRow.id, item.productId, item.quantity, item.priceKopecks],
      );
    }

    return this.findById(orderRow.id, exec).then((o) => {
      if (!o) throw new Error('order not found after creation');
      return o;
    });
  }

  async findById(id: string, exec?: TransactionHandle): Promise<Order | null> {
    const res = await this.exec(exec).query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) return null;
    const items = await this.loadItems([row.id], exec);
    return rowToOrder(row, items.get(row.id) ?? []);
  }

  async findByUserId(userId: string, exec?: TransactionHandle): Promise<Order[]> {
    const res = await this.exec(exec).query<OrderRow>(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );
    const ids = res.rows.map((r) => r.id);
    const items = await this.loadItems(ids, exec);
    return res.rows.map((r) => rowToOrder(r, items.get(r.id) ?? []));
  }

  async findAll(exec?: TransactionHandle): Promise<Order[]> {
    const res = await this.exec(exec).query<OrderRow>(
      'SELECT * FROM orders ORDER BY created_at DESC',
    );
    const ids = res.rows.map((r) => r.id);
    const items = await this.loadItems(ids, exec);
    return res.rows.map((r) => rowToOrder(r, items.get(r.id) ?? []));
  }

  async findByRegion(region: string, exec?: TransactionHandle): Promise<Order[]> {
    const res = await this.exec(exec).query<OrderRow>(
      'SELECT * FROM orders WHERE lower(delivery_region) = lower($1) ORDER BY created_at DESC',
      [region],
    );
    const ids = res.rows.map((r) => r.id);
    const items = await this.loadItems(ids, exec);
    return res.rows.map((r) => rowToOrder(r, items.get(r.id) ?? []));
  }

  async updateStatus(
    id: string,
    status: OrderStatus,
    fields?: {
      paidAt?: Date | null;
      deliveredAt?: Date | null;
      cancelledAt?: Date | null;
      assemblyStartedAt?: Date | null;
    },
    exec?: TransactionHandle,
  ): Promise<Order> {
    const sets = ['status = $2'];
    const params: unknown[] = [id, status];
    let i = 3;
    if (fields?.paidAt !== undefined) {
      sets.push(`paid_at = $${i++}`);
      params.push(fields.paidAt);
    }
    if (fields?.deliveredAt !== undefined) {
      sets.push(`delivered_at = $${i++}`);
      params.push(fields.deliveredAt);
    }
    if (fields?.cancelledAt !== undefined) {
      sets.push(`cancelled_at = $${i++}`);
      params.push(fields.cancelledAt);
    }
    if (fields?.assemblyStartedAt !== undefined) {
      sets.push(`assembly_started_at = $${i++}`);
      params.push(fields.assemblyStartedAt);
    }
    await this.exec(exec).query(
      `UPDATE orders SET ${sets.join(', ')} WHERE id = $1`,
      params,
    );
    const order = await this.findById(id, exec);
    if (!order) throw new Error('order not found after status update');
    return order;
  }
}
