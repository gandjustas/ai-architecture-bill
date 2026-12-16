import type { Database } from '../../../infrastructure/postgres.js';
import type { Currency } from '../../../shared/money.js';
import type {
  CartRepository, OrderPaymentReader, OrderReader, OrderRepository, OrderScope, RecordedOrderPayment,
} from '../application/ports.js';
import type { CartItem, Order, OrderItem, OrderPaymentRecord, OrderStatus, PromoCode } from '../domain/order.js';
import type { OrderReturn } from '../domain/order-return.js';

export class PostgresCarts implements CartRepository {
  constructor(private readonly database: Database) {}

  async lock(buyerId: string): Promise<void> {
    await this.database.query('INSERT INTO carts (buyer_id) VALUES ($1) ON CONFLICT DO NOTHING', [buyerId]);
    await this.database.query('SELECT buyer_id FROM carts WHERE buyer_id = $1 FOR UPDATE', [buyerId]);
  }

  async getItems(buyerId: string): Promise<CartItem[]> {
    const result = await this.database.query<CartItem>(
      'SELECT product_id AS "productId", quantity FROM cart_items WHERE buyer_id = $1 ORDER BY product_id',
      [buyerId],
    );
    return result.rows;
  }

  async setItem(buyerId: string, item: CartItem): Promise<void> {
    await this.database.query(
      `INSERT INTO cart_items (buyer_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (buyer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [buyerId, item.productId, item.quantity],
    );
  }

  async removeItem(buyerId: string, productId: string): Promise<void> {
    await this.database.query('DELETE FROM cart_items WHERE buyer_id = $1 AND product_id = $2', [buyerId, productId]);
  }

  async clear(buyerId: string): Promise<void> {
    await this.database.query('DELETE FROM cart_items WHERE buyer_id = $1', [buyerId]);
  }
}

interface OrderRow {
  id: string;
  buyer_id: string;
  shipping_region: string | null;
  shipping_address_line: string | null;
  status: OrderStatus;
  assembly_started: boolean;
  subtotal_minor: string;
  discount_minor: string;
  total_minor: string;
  promo_code: PromoCode | null;
  currency: Currency;
  created_at: Date;
  cancellation_reason: string | null;
  items: OrderItem[];
  payments: OrderPaymentRecord[];
  returns: OrderReturn[];
}

interface PaymentRow extends Omit<RecordedOrderPayment, 'amountMinor' | 'refundedMinor'> {
  amountMinor: string;
  refundedMinor: string;
}

const ORDER_QUERY = `
  SELECT o.id, o.buyer_id, o.shipping_region, o.shipping_address_line, o.status, o.assembly_started,
         o.subtotal_minor, o.discount_minor, o.total_minor, o.promo_code, o.currency, o.created_at,
         o.cancellation_reason,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'productId', i.product_id, 'name', i.name,
             'unitPriceMinor', i.unit_price_minor, 'currency', o.currency, 'quantity', i.quantity
           ) ORDER BY i.product_id)
           FROM order_items i WHERE i.order_id = o.id
         ), '[]'::jsonb) AS items,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'id', p.id, 'amountMinor', p.amount_minor, 'method', p.method,
             'paymentReference', p.payment_reference, 'refundReference', p.refund_reference,
             'refundedMinor', p.refunded_minor
           ) ORDER BY p.id)
           FROM order_payments p WHERE p.order_id = o.id
         ), '[]'::jsonb) AS payments,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'id', r.id, 'items', r.items, 'amountMinor', r.amount_minor, 'currency', o.currency,
             'reason', r.reason, 'completed', r.completed,
             'payments', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'paymentId', rp.payment_id, 'amountMinor', rp.amount_minor, 'refundReference', rp.refund_reference
               ) ORDER BY rp.payment_id)
               FROM order_return_payments rp WHERE rp.order_id = r.order_id AND rp.return_id = r.id
             ), '[]'::jsonb)
           ) ORDER BY r.id)
           FROM order_returns r WHERE r.order_id = o.id
         ), '[]'::jsonb) AS returns
  FROM orders o`;

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    buyerId: row.buyer_id,
    shippingAddress: row.shipping_region !== null && row.shipping_address_line !== null
      ? { region: row.shipping_region, addressLine: row.shipping_address_line }
      : null,
    status: row.status,
    assemblyStarted: row.assembly_started,
    items: row.items,
    subtotalMinor: Number(row.subtotal_minor),
    discountMinor: Number(row.discount_minor),
    totalMinor: Number(row.total_minor),
    promoCode: row.promo_code,
    currency: row.currency,
    createdAt: row.created_at,
    payments: row.payments,
    returns: row.returns,
    cancellationReason: row.cancellation_reason,
  };
}

function scopeFilter(scope: OrderScope) {
  return 'buyerId' in scope
    ? { column: 'o.buyer_id', value: scope.buyerId }
    : { column: 'o.shipping_region', value: scope.region };
}

export class PostgresOrders implements OrderReader, OrderRepository, OrderPaymentReader {
  constructor(private readonly database: Database) {}

  async list(scope: OrderScope): Promise<Order[]> {
    const filter = scopeFilter(scope);
    const result = await this.database.query<OrderRow>(
      `${ORDER_QUERY} WHERE ${filter.column} = $1 ORDER BY o.created_at DESC, o.id DESC`,
      [filter.value],
    );
    return result.rows.map(toOrder);
  }

  async listPayments(region: string): Promise<RecordedOrderPayment[]> {
    const result = await this.database.query<PaymentRow>(
      `SELECT p.id AS "paymentId", o.id AS "orderId", p.amount_minor AS "amountMinor", o.currency, p.method,
              p.payment_reference AS "paymentReference", p.refund_reference AS "refundReference",
              p.refund_reason AS "refundReason", p.refunded_minor AS "refundedMinor",
              CASE WHEN p.refund_reference IS NOT NULL THEN 'refunded'
                   WHEN p.refunded_minor > 0 THEN 'partially_refunded' ELSE 'paid' END AS status
       FROM order_payments p JOIN orders o ON o.id = p.order_id
       WHERE o.shipping_region = $1
       ORDER BY o.created_at DESC, o.id DESC, p.id`,
      [region],
    );
    return result.rows.map(row => ({
      ...row, amountMinor: Number(row.amountMinor), refundedMinor: Number(row.refundedMinor),
    }));
  }

  async find(id: string, scope: OrderScope): Promise<Order | undefined> {
    const filter = scopeFilter(scope);
    const result = await this.database.query<OrderRow>(
      `${ORDER_QUERY} WHERE o.id = $1 AND ${filter.column} = $2`,
      [id, filter.value],
    );
    return result.rows[0] && toOrder(result.rows[0]);
  }

  async lock(id: string, scope: OrderScope): Promise<Order | undefined> {
    const filter = scopeFilter(scope);
    const result = await this.database.query(
      `SELECT o.id FROM orders o WHERE o.id = $1 AND ${filter.column} = $2 FOR UPDATE OF o`,
      [id, filter.value],
    );
    if (result.rowCount === 0) {
      return undefined;
    }

    // Read payments in a fresh snapshot after any competing transaction releases the lock.
    return this.find(id, scope);
  }

  async create(order: Order): Promise<void> {
    await this.database.query(
      `INSERT INTO orders (
         id, buyer_id, status, total_minor, currency, created_at,
         assembly_started, cancellation_reason, subtotal_minor, discount_minor, promo_code,
         shipping_region, shipping_address_line
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        order.id, order.buyerId, order.status, order.totalMinor, order.currency,
        order.createdAt,
        order.assemblyStarted, order.cancellationReason,
        order.subtotalMinor, order.discountMinor, order.promoCode,
        order.shippingAddress?.region ?? null, order.shippingAddress?.addressLine ?? null,
      ],
    );
    for (const item of order.items) {
      await this.database.query(
        `INSERT INTO order_items (order_id, product_id, name, unit_price_minor, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.productId, item.name, item.unitPriceMinor, item.quantity],
      );
    }
  }

  async saveStatus(order: Order): Promise<void> {
    await this.database.query(
      'UPDATE orders SET status = $2, assembly_started = $3, cancellation_reason = $4 WHERE id = $1',
      [order.id, order.status, order.assemblyStarted, order.cancellationReason],
    );
  }

  async addPayment(orderId: string, payment: OrderPaymentRecord): Promise<void> {
    await this.database.query(
      `INSERT INTO order_payments (order_id, id, amount_minor, method, payment_reference)
       VALUES ($1, $2, $3, $4, $5)`,
      [orderId, payment.id, payment.amountMinor, payment.method, payment.paymentReference],
    );
  }

  async saveRefund(
    orderId: string, paymentId: string, amountMinor: number, reference: string, reason: string,
  ): Promise<void> {
    await this.database.query(
      `UPDATE order_payments SET refunded_minor = refunded_minor + $3, refund_reason = $5,
         refund_reference = CASE WHEN refunded_minor + $3 = amount_minor THEN $4 ELSE refund_reference END
       WHERE order_id = $1 AND id = $2`,
      [orderId, paymentId, amountMinor, reference, reason],
    );
  }

  async createReturn(orderId: string, record: OrderReturn): Promise<void> {
    await this.database.query(
      'INSERT INTO order_returns (order_id, id, items, amount_minor, reason) VALUES ($1, $2, $3::jsonb, $4, $5)',
      [orderId, record.id, JSON.stringify(record.items), record.amountMinor, record.reason],
    );
    for (const payment of record.payments) {
      await this.database.query(
        'INSERT INTO order_return_payments (order_id, return_id, payment_id, amount_minor) VALUES ($1, $2, $3, $4)',
        [orderId, record.id, payment.paymentId, payment.amountMinor],
      );
    }
  }

  async saveReturnPayment(orderId: string, returnId: string, paymentId: string, reference: string): Promise<void> {
    await this.database.query(
      `UPDATE order_return_payments SET refund_reference = $4
       WHERE order_id = $1 AND return_id = $2 AND payment_id = $3`,
      [orderId, returnId, paymentId, reference],
    );
  }

  async completeReturn(orderId: string, returnId: string): Promise<void> {
    await this.database.query(
      'UPDATE order_returns SET completed = true WHERE order_id = $1 AND id = $2',
      [orderId, returnId],
    );
  }
}
