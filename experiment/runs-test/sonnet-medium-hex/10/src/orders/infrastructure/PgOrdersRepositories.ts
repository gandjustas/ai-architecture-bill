import { Pool } from 'pg';
import { CartRepository, OrderRepository } from '../application/ports';
import { CartItem, Order, OrderStatus } from '../domain/Order';

export const ordersSchema = `
CREATE TABLE IF NOT EXISTS cart_items (
  user_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','paid','cancelled')),
  total_cents BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_cents BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders (region);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_cents BIGINT NOT NULL DEFAULT 0;
UPDATE orders SET paid_cents = total_cents WHERE status IN ('paid','delivered') AND paid_cents = 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('pending','paid','delivered','cancelled'));
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id);
CREATE TABLE IF NOT EXISTS order_items (
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0`;

export class PgCartRepository implements CartRepository {
  constructor(private pool: Pool) {}
  async getItems(userId: string): Promise<CartItem[]> {
    const r = await this.pool.query('SELECT product_id, quantity FROM cart_items WHERE user_id=$1 ORDER BY product_id', [userId]);
    return r.rows.map((x) => ({ productId: x.product_id, quantity: x.quantity }));
  }
  async addItem(userId: string, productId: string, quantity: number) {
    await this.pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [userId, productId, quantity]);
  }
  async removeItem(userId: string, productId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(productId)) return false;
    const r = await this.pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [userId, productId]);
    return (r.rowCount ?? 0) > 0;
  }
  async clear(userId: string) {
    await this.pool.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  }
}

export class PgOrderRepository implements OrderRepository {
  constructor(private pool: Pool) {}

  async create(o: Order) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('INSERT INTO orders (id,user_id,status,total_cents,created_at,currency,subtotal_cents,discount_cents,promo_code,region,delivery_address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [o.id, o.userId, o.status, o.totalCents, o.createdAt, o.currency, o.subtotalCents, o.discountCents, o.promoCode, o.region, JSON.stringify(o.deliveryAddress)]);
      for (const i of o.items) {
        await c.query('INSERT INTO order_items (order_id,product_id,name,price_cents,quantity,currency,returned_quantity) VALUES ($1,$2,$3,$4,$5,$6,0)',
          [o.id, i.productId, i.name, i.priceCents, i.quantity, i.currency]);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }

  async findById(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    return (await this.load('WHERE id=$1', [id]))[0] ?? null;
  }
  listByUser(userId: string) { return this.load('WHERE user_id=$1', [userId]); }
  listVisibleToStaff(userId: string, region: string | null) { return this.load('WHERE user_id=$1 OR region=$2', [userId, region]); }

  async cancel(id: string, from: OrderStatus, reason: string, expectedPaidCents: number) {
    const r = await this.pool.query(
      "UPDATE orders SET status='cancelled', cancel_reason=$3 WHERE id=$1 AND status=$2 AND assembly_started_at IS NULL AND paid_cents=$4", [id, from, reason, expectedPaidCents]);
    return r.rowCount === 1;
  }
  async reopen(id: string, to: OrderStatus, paidCents: number) {
    await this.pool.query("UPDATE orders SET status=$2, paid_cents=$3, cancel_reason=NULL WHERE id=$1 AND status='cancelled'", [id, to, paidCents]);
  }
  async claimRefund(id: string, items: { productId: string; quantity: number }[], amountCents: number, expectedRefundedCents: number) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const o = await c.query(
        "UPDATE orders SET paid_cents = paid_cents - $2, refunded_cents = refunded_cents + $2 WHERE id=$1 AND status IN ('paid','delivered') AND refunded_cents=$3 AND paid_cents >= $2",
        [id, amountCents, expectedRefundedCents]);
      let ok = o.rowCount === 1;
      for (const it of items) {
        if (!ok) break;
        const r = await c.query(
          'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id=$1 AND product_id=$2 AND returned_quantity + $3 <= quantity',
          [id, it.productId, it.quantity]);
        ok = r.rowCount === 1;
      }
      await c.query(ok ? 'COMMIT' : 'ROLLBACK');
      return ok;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }
  async undoRefundClaim(id: string, items: { productId: string; quantity: number }[], unrefundedCents: number) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE orders SET paid_cents = paid_cents + $2, refunded_cents = refunded_cents - $2 WHERE id=$1', [id, unrefundedCents]);
      for (const it of items) {
        await c.query('UPDATE order_items SET returned_quantity = returned_quantity - $3 WHERE order_id=$1 AND product_id=$2', [id, it.productId, it.quantity]);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }
  async addPayment(id: string, amountCents: number) {
    const r = await this.pool.query(
      `UPDATE orders SET paid_cents = paid_cents + $2,
         status = CASE WHEN paid_cents + $2 >= total_cents THEN 'paid' ELSE 'pending' END
       WHERE id=$1 AND status='pending' AND paid_cents + $2 <= total_cents
       RETURNING status, paid_cents`, [id, amountCents]);
    return r.rows[0] ? { status: r.rows[0].status as 'pending' | 'paid', paidCents: Number(r.rows[0].paid_cents) } : null;
  }
  async startAssembly(id: string, at: Date) {
    const r = await this.pool.query(
      "UPDATE orders SET assembly_started_at=$2 WHERE id=$1 AND assembly_started_at IS NULL AND status IN ('pending','paid')", [id, at]);
    return r.rowCount === 1;
  }
  async transition(id: string, from: OrderStatus, to: OrderStatus) {
    const r = await this.pool.query('UPDATE orders SET status=$3 WHERE id=$1 AND status=$2', [id, from, to]);
    return r.rowCount === 1;
  }

  private async load(where: string, params: unknown[]): Promise<Order[]> {
    const os = await this.pool.query(`SELECT * FROM orders ${where} ORDER BY created_at DESC, id`, params);
    if (!os.rows.length) return [];
    const is = await this.pool.query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY name', [os.rows.map((o) => o.id)]);
    return os.rows.map((o) => ({
      id: o.id, userId: o.user_id, status: o.status, totalCents: Number(o.total_cents), region: o.region, deliveryAddress: o.delivery_address, paidCents: Number(o.paid_cents), refundedCents: Number(o.refunded_cents), subtotalCents: Number(o.subtotal_cents ?? o.total_cents), discountCents: Number(o.discount_cents), promoCode: o.promo_code, currency: o.currency, createdAt: o.created_at,
      assemblyStartedAt: o.assembly_started_at, cancelReason: o.cancel_reason,
      items: is.rows.filter((i) => i.order_id === o.id)
        .map((i) => ({ productId: i.product_id, name: i.name, priceCents: i.price_cents, currency: i.currency, quantity: i.quantity, returnedQuantity: i.returned_quantity }))
    }));
  }
}
