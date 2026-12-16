import { Currency } from '../../shared/domain/money';
import { Database } from '../../shared/infrastructure/database';
import { Cart } from '../domain/cart';
import { Order, OrderLine, OrderStatus } from '../domain/order';
import { DiscountType } from '../domain/pricing';
import { CartRepository, OrderRepository } from '../domain/repositories';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async get(customerId: string): Promise<Cart> {
    const { rows } = await this.db.query<{ product_id: string; quantity: number }>(
      'SELECT product_id, quantity FROM cart_items WHERE customer_id = $1 ORDER BY product_id',
      [customerId],
    );
    return new Cart(customerId, rows.map((r) => ({ productId: r.product_id, quantity: r.quantity })));
  }

  async save(cart: Cart): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.query('DELETE FROM cart_items WHERE customer_id = $1', [cart.customerId]);
      for (const line of cart.lines) {
        await this.db.query('INSERT INTO cart_items (customer_id, product_id, quantity) VALUES ($1, $2, $3)', [
          cart.customerId,
          line.productId,
          line.quantity,
        ]);
      }
    });
  }
}

interface OrderRow {
  id: string;
  customer_id: string;
  currency: Currency;
  status: OrderStatus;
  assembly_started_at: Date | null;
  promo_code: string | null;
  discount_type: DiscountType | null;
  discount_percent: number | null;
  discount_kopecks: string;
  paid_kopecks: string;
  refunded_kopecks: string;
  delivery_region: string | null;
  delivery_city: string | null;
  delivery_street: string | null;
  delivery_postal_code: string | null;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: string;
  quantity: number;
  refunded_quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  findById(id: string): Promise<Order | null> {
    return this.findOne(id, '');
  }

  findByIdForUpdate(id: string): Promise<Order | null> {
    return this.findOne(id, 'FOR UPDATE');
  }

  async listByCustomer(customerId: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC, id',
      [customerId],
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

  async save(order: Order): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.query(
        `INSERT INTO orders (id, customer_id, status, total_kopecks, created_at, updated_at, currency,
           assembly_started_at, cancellation_reason, promo_code, discount_type, discount_percent, discount_kopecks, paid_kopecks,
           delivery_region, delivery_city, delivery_street, delivery_postal_code, refunded_kopecks)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = EXCLUDED.updated_at,
           assembly_started_at = EXCLUDED.assembly_started_at, cancellation_reason = EXCLUDED.cancellation_reason,
           paid_kopecks = EXCLUDED.paid_kopecks, refunded_kopecks = EXCLUDED.refunded_kopecks`,
        [order.id, order.customerId, order.status, order.totalKopecks, order.createdAt, order.updatedAt, order.currency,
          order.assemblyStartedAt, order.cancellationReason, order.promoCode,
          order.discount?.type ?? null, order.discount?.percent ?? null, order.discountKopecks, order.paidKopecks,
          order.deliveryAddress?.region ?? null, order.deliveryAddress?.city ?? null,
          order.deliveryAddress?.street ?? null, order.deliveryAddress?.postalCode ?? null, order.refundedKopecks],
      );
      for (const l of order.lines) {
        await this.db.query(
          `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity, refunded_quantity)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (order_id, product_id) DO UPDATE SET refunded_quantity = EXCLUDED.refunded_quantity`,
          [order.id, l.productId, l.productName, l.unitPriceKopecks, l.quantity, l.refundedQuantity],
        );
      }
    });
  }

  private async findOne(id: string, lock: string): Promise<Order | null> {
    if (!UUID_RE.test(id)) return null;
    const { rows } = await this.db.query<OrderRow>(`SELECT * FROM orders WHERE id = $1 ${lock}`, [id]);
    const [order] = await this.hydrate(rows);
    return order ?? null;
  }

  private async hydrate(rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];
    const { rows: items } = await this.db.query<ItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_name, product_id',
      [rows.map((r) => r.id)],
    );
    const byOrder = new Map<string, OrderLine[]>();
    for (const i of items) {
      const list = byOrder.get(i.order_id) ?? [];
      list.push({
        productId: i.product_id,
        productName: i.product_name,
        unitPriceKopecks: Number(i.unit_price_kopecks),
        quantity: i.quantity,
        refundedQuantity: i.refunded_quantity,
      });
      byOrder.set(i.order_id, list);
    }
    return rows.map((r) =>
      Order.restore({
        id: r.id,
        customerId: r.customer_id,
        currency: r.currency,
        status: r.status,
        lines: byOrder.get(r.id) ?? [],
        assemblyStartedAt: r.assembly_started_at ? new Date(r.assembly_started_at) : null,
        cancellationReason: r.cancellation_reason,
        promoCode: r.promo_code,
        deliveryAddress: r.delivery_region
          ? { region: r.delivery_region, city: r.delivery_city ?? '', street: r.delivery_street ?? '', postalCode: r.delivery_postal_code }
          : null,
        paidKopecks: Number(r.paid_kopecks),
        refundedKopecks: Number(r.refunded_kopecks),
        discount: r.discount_type
          ? { type: r.discount_type, percent: r.discount_percent!, amountKopecks: Number(r.discount_kopecks) }
          : null,
        createdAt: new Date(r.created_at),
        updatedAt: new Date(r.updated_at),
      }),
    );
  }
}
