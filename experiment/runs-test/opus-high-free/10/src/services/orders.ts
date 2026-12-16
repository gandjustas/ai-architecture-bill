import type { Pool, PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { withTransaction } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Currency } from '../money';
import { canInRegion } from '../permissions';
import { type DeliveryAddress, assertRegionExists } from '../regions';
import { type ItemRefund, loadItemRefunds } from './item-refunds';
import { Payment, Refund, listPayments, listRefunds } from './payment-records';
import { type AppliedDiscount, type DiscountType, normalizePromoCode, priceOrder } from './pricing';

/**
 * pending → paid → delivered; pending or paid → cancelled (a paid order is refunded).
 * Assembly is a separate mark (assemblyStartedAt), not a status: it can start before or
 * after payment, and once it has started the order can no longer be cancelled.
 */
export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  quantity: number;
  /** Units refunded (and returned to stock) by item refunds; the rest are still in the order. */
  refundedQuantity: number;
  priceMinor: number;
  subtotalMinor: number;
}

export interface Order {
  id: number;
  userId: number;
  userEmail: string;
  status: OrderStatus;
  /** All amounts of the order, its items, payments and refunds are in this currency. */
  currency: Currency;
  /** Σ price × quantity of the items. */
  subtotalMinor: number;
  discountMinor: number;
  /** What the customer pays: subtotal − discount. Payments, refunds and the minimum use it. */
  totalMinor: number;
  /** Sum of the successful payments. The order is paid once it reaches totalMinor. */
  paidMinor: number;
  /** What is still to be paid: totalMinor − paidMinor (0 for a cancelled order). */
  remainingMinor: number;
  /** Sum of the successful refunds (item refunds and cancellation). */
  refundedMinor: number;
  /** The discount that was applied (the larger one; they do not stack), or null. */
  discount: AppliedDiscount | null;
  /** Promo code entered at checkout, if any (even when the volume discount won). */
  promoCode: string | null;
  /** Where the order goes, as entered at checkout. */
  deliveryAddress: DeliveryAddress | null;
  /** Region of the delivery address; staff of this region see and handle the order. */
  deliveryRegion: string | null;
  createdAt: string;
  paidAt: string | null;
  /** Set once warehouse assembly has started; from then on the order cannot be cancelled. */
  assemblyStartedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  cancelledBy: number | null;
  /** Set while a cancellation is half done (some refunds failed); the order is frozen until it completes. */
  cancellationRequestedAt: string | null;
  items: OrderItem[];
}

interface OrderRow {
  id: number;
  user_id: number;
  email: string;
  status: OrderStatus;
  currency: Currency;
  subtotal_minor: number;
  discount_minor: number;
  discount_type: DiscountType | null;
  discount_percent: number | null;
  promo_code: string | null;
  delivery_address: DeliveryAddress | null;
  delivery_region: string | null;
  total_minor: number;
  paid_minor: number;
  refunded_minor: number;
  created_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  cancelled_by: number | null;
  cancellation_requested_at: Date | null;
}

type Queryable = Pool | PoolClient;

async function loadOrders(db: Queryable, where: string, params: unknown[]): Promise<Order[]> {
  const { rows } = await db.query<OrderRow>(
    `SELECT o.*, u.email
     FROM orders o JOIN users u ON u.id = o.user_id
     ${where}
     ORDER BY o.id DESC`,
    params,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const items = await db.query<{
    order_id: number;
    product_id: number;
    product_name: string;
    quantity: number;
    refunded_quantity: number;
    price_minor: number;
  }>('SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY order_id, product_id', [ids]);
  const byOrder = new Map<number, OrderItem[]>();
  for (const it of items.rows) {
    const list = byOrder.get(it.order_id) ?? [];
    list.push({
      productId: it.product_id,
      name: it.product_name,
      quantity: it.quantity,
      refundedQuantity: it.refunded_quantity,
      priceMinor: it.price_minor,
      subtotalMinor: it.price_minor * it.quantity,
    });
    byOrder.set(it.order_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    userEmail: r.email,
    status: r.status,
    currency: r.currency,
    subtotalMinor: r.subtotal_minor,
    discountMinor: r.discount_minor,
    totalMinor: r.total_minor,
    paidMinor: r.paid_minor,
    remainingMinor: r.status === 'cancelled' ? 0 : r.total_minor - r.paid_minor,
    refundedMinor: r.refunded_minor,
    discount: r.discount_type
      ? {
          type: r.discount_type,
          percent: r.discount_percent!,
          promoCode: r.discount_type === 'promo' ? r.promo_code : null,
        }
      : null,
    promoCode: r.promo_code,
    deliveryAddress: r.delivery_address,
    deliveryRegion: r.delivery_region,
    createdAt: r.created_at.toISOString(),
    paidAt: r.paid_at ? r.paid_at.toISOString() : null,
    assemblyStartedAt: r.assembly_started_at ? r.assembly_started_at.toISOString() : null,
    deliveredAt: r.delivered_at ? r.delivered_at.toISOString() : null,
    cancelledAt: r.cancelled_at ? r.cancelled_at.toISOString() : null,
    cancellationReason: r.cancellation_reason,
    cancelledBy: r.cancelled_by,
    cancellationRequestedAt: r.cancellation_requested_at ? r.cancellation_requested_at.toISOString() : null,
    items: byOrder.get(r.id) ?? [],
  }));
}

export async function loadOrder(db: Queryable, orderId: number): Promise<Order> {
  const [order] = await loadOrders(db, 'WHERE o.id = $1', [orderId]);
  if (!order) throw notFound('Order not found');
  return order;
}

/**
 * Whether a user who did not place the order may learn that it exists: staff who see orders
 * or payments of its delivery region. They get 403 where they lack a right; anyone else 404.
 */
export function staffSeesOrder(user: AuthUser, deliveryRegion: string | null): boolean {
  return canInRegion(user, 'orders:read:region', deliveryRegion) || canInRegion(user, 'payments:read:region', deliveryRegion);
}

/**
 * Everyone sees their own orders; users with orders:read:region (manager, admin) also see
 * the orders delivered to their own region.
 */
export async function listOrders(
  pool: Pool,
  user: AuthUser,
  filter: { status?: OrderStatus; currency?: Currency } = {},
): Promise<Order[]> {
  const { status, currency } = filter;
  const conds: string[] = [];
  const params: unknown[] = [];
  params.push(user.id);
  if (canInRegion(user, 'orders:read:region', user.region)) {
    params.push(user.region);
    conds.push(`(o.user_id = $${params.length - 1} OR o.delivery_region = $${params.length})`);
  } else {
    conds.push(`o.user_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conds.push(`o.status = $${params.length}`);
  }
  if (currency) {
    params.push(currency);
    conds.push(`o.currency = $${params.length}`);
  }
  return loadOrders(pool, conds.length ? `WHERE ${conds.join(' AND ')}` : '', params);
}

/**
 * Returns the order if the user may see it (owner, or orders:read:region in the order's
 * delivery region); any other order is reported as not found. Payments and refunds are
 * included only for the owner and for users who may see payments of that region (a manager
 * sees the order but not how it was paid). Item refunds are listed for everyone who sees the
 * order, with their payment parts only for those who see payments.
 */
export async function getOrder(
  pool: Pool,
  user: AuthUser,
  orderId: number,
): Promise<
  Order & { itemRefunds: Array<ItemRefund | Omit<ItemRefund, 'refunds'>>; payments?: Payment[]; refunds?: Refund[] }
> {
  const [order] = await loadOrders(pool, 'WHERE o.id = $1', [orderId]);
  const isOwner = order?.userId === user.id;
  if (!order || (!isOwner && !canInRegion(user, 'orders:read:region', order.deliveryRegion))) {
    throw notFound('Order not found');
  }
  const itemRefunds = await loadItemRefunds(pool, orderId);
  if (!isOwner && !canInRegion(user, 'payments:read:region', order.deliveryRegion)) {
    // Item refunds without their payment parts: this user does not see payments.
    return { ...order, itemRefunds: itemRefunds.map(({ refunds: _parts, ...rest }) => rest) };
  }
  return {
    ...order,
    itemRefunds,
    payments: await listPayments(pool, orderId),
    refunds: await listRefunds(pool, orderId),
  };
}

/**
 * Creates an order from the user's cart. Within one transaction the cart lines and
 * product rows are locked (in product id order, to avoid deadlocks), stock is checked
 * and decremented, prices are snapshotted into the order and the cart is emptied.
 * All products must share one currency, which becomes the order currency. The delivery
 * address is stored with the order; its region becomes the order's delivery region.
 */
export async function placeOrder(
  pool: Pool,
  user: AuthUser,
  deliveryAddress: DeliveryAddress,
  promoCode?: string | null,
): Promise<Order> {
  // Reject an unknown promo code or region before touching the cart or stock.
  normalizePromoCode(promoCode);
  await assertRegionExists(pool, deliveryAddress.region);
  const orderId = await withTransaction(pool, async (client) => {
    const { rows: lines } = await client.query<{
      product_id: number;
      quantity: number;
      name: string;
      price_minor: number;
      currency: Currency;
      stock: number;
    }>(
      `SELECT c.product_id, c.quantity, p.name, p.price_minor, p.currency, p.stock
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1
       ORDER BY p.id
       FOR UPDATE`,
      [user.id],
    );
    if (lines.length === 0) {
      throw badRequest('Cart is empty');
    }

    // Checked again here: a product's currency may have changed after it was put in the cart.
    const currencies = [...new Set(lines.map((l) => l.currency))];
    if (currencies.length > 1) {
      throw conflict('currency_mismatch', 'An order cannot mix products in different currencies', {
        currencies,
        items: lines.map((l) => ({ productId: l.product_id, currency: l.currency })),
      });
    }
    const currency = currencies[0];

    const shortages = lines
      .filter((l) => l.quantity > l.stock)
      .map((l) => ({ productId: l.product_id, name: l.name, requested: l.quantity, available: l.stock }));
    if (shortages.length > 0) {
      throw conflict('insufficient_stock', 'Not enough stock for some products', shortages);
    }

    const subtotal = lines.reduce((s, l) => s + l.price_minor * l.quantity, 0);
    if (!Number.isSafeInteger(subtotal)) {
      throw badRequest('Order total is too large');
    }
    const pricing = priceOrder(subtotal, currency, promoCode);

    for (const l of lines) {
      await client.query('UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1', [
        l.product_id,
        l.quantity,
      ]);
    }

    const { rows: [order] } = await client.query<{ id: number }>(
      `INSERT INTO orders
         (user_id, status, currency, subtotal_minor, discount_minor, total_minor,
          discount_type, discount_percent, promo_code, delivery_address, delivery_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        user.id,
        currency,
        pricing.subtotalMinor,
        pricing.discountMinor,
        pricing.totalMinor,
        pricing.discount?.type ?? null,
        pricing.discount?.percent ?? null,
        pricing.promoCode,
        JSON.stringify(deliveryAddress),
        deliveryAddress.region,
      ],
    );
    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, quantity, price_minor)
       SELECT $1, * FROM UNNEST($2::bigint[], $3::text[], $4::int[], $5::bigint[])`,
      [
        order.id,
        lines.map((l) => l.product_id),
        lines.map((l) => l.name),
        lines.map((l) => l.quantity),
        lines.map((l) => l.price_minor),
      ],
    );
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return order.id;
  });
  return loadOrder(pool, orderId);
}

export interface LockedOrder {
  id: number;
  user_id: number;
  status: OrderStatus;
  currency: Currency;
  total_minor: number;
  paid_minor: number;
  refunded_minor: number;
  assembly_started_at: Date | null;
  cancellation_requested_at: Date | null;
  cancellation_reason: string | null;
  delivery_region: string | null;
}

/** Locks the order row for the rest of the transaction. */
export async function lockOrder(client: PoolClient, orderId: number): Promise<LockedOrder | null> {
  const { rows } = await client.query<LockedOrder>(
    `SELECT id, user_id, status, currency, total_minor, paid_minor, refunded_minor, assembly_started_at,
            cancellation_requested_at, cancellation_reason, delivery_region
     FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return rows[0] ?? null;
}

/** Payment is only possible while the order is pending and no cancellation is under way. */
export function assertPayable(order: Pick<LockedOrder, 'status' | 'cancellation_requested_at'>): void {
  if (order.status === 'paid' || order.status === 'delivered') {
    throw conflict('order_already_paid', 'Order is already paid');
  }
  if (order.status === 'cancelled') {
    throw conflict('order_cancelled', 'Order is cancelled');
  }
  assertNoCancellationInProgress(order);
}

/** A half-done cancellation (some refunds failed) freezes the order until it is retried. */
export function assertNoCancellationInProgress(order: Pick<LockedOrder, 'cancellation_requested_at'>): void {
  if (order.cancellation_requested_at) {
    throw conflict('cancellation_in_progress', 'The order is being cancelled; retry the cancellation to finish it', {
      cancellationRequestedAt: order.cancellation_requested_at.toISOString(),
    });
  }
}
