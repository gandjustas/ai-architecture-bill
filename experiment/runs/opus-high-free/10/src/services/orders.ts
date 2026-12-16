import { AuthUser } from '../auth';
import { pool, Queryable, withTransaction } from '../db';
import { AppError, conflict, forbidden, notFound } from '../errors';
import { Currency } from '../money';
import { hasPermission, hasRegionalPermission, Permission } from '../permissions';
import { DiscountType, isKnownPromoCode, normalizePromoCode, priceOrder } from '../pricing';
import { assertRegionExists } from '../regions';

/** Delivery address given by the buyer at checkout; `region` decides which staff see the order. */
export interface DeliveryAddress {
  /** ISO 3166-2 region code, one of the `regions` table. */
  region: string;
  city: string;
  /** Street, house, apartment. */
  line: string;
  postalCode?: string;
  recipient?: string;
  phone?: string;
}

export type OrderStatus =
  | 'awaiting_payment'
  | 'payment_processing'
  | 'paid'
  | 'refund_processing'
  | 'delivered'
  | 'cancelled';

export const ORDER_STATUSES = [
  'awaiting_payment',
  'payment_processing',
  'paid',
  'refund_processing',
  'delivered',
  'cancelled',
] as const satisfies readonly OrderStatus[];

/** All amounts of an order are in minor units of `Order.currency`. */
export interface OrderItem {
  productId: number;
  name: string;
  unitPriceMinor: number;
  quantity: number;
  /** Units refunded by item returns (including a return still in progress). */
  returnedQuantity: number;
  lineTotalMinor: number;
}

/** A refund of part of the order's items, without cancelling the order. */
export interface OrderReturn {
  id: number;
  status: 'pending' | 'succeeded' | 'failed' | 'partially_refunded';
  /** The items' value with the order's discount applied. */
  amountMinor: number;
  reason: string;
  createdBy: number;
  createdAt: string;
  completedAt: string | null;
  items: { productId: number; quantity: number; valueMinor: number }[];
}

export type PaymentMethod = 'card' | 'paypal';

export interface PaymentAttempt {
  id: number;
  method: PaymentMethod;
  status: 'pending' | 'succeeded' | 'declined' | 'error' | 'cancelled';
  currency: Currency;
  amountMinor: number;
  cardLast4: string | null;
  /** PayPal only, while the payment waits for the buyer's approval. */
  approveUrl: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface Refund {
  id: number;
  paymentId: number;
  /** The item return this refund belongs to; null for a cancellation refund. */
  returnId: number | null;
  status: 'pending' | 'succeeded' | 'failed';
  /** Cancellation or item-return reason the refund was issued for. */
  reason: string | null;
  currency: Currency;
  amountMinor: number;
  failureReason: string | null;
  createdAt: string;
}

export interface Order {
  id: number;
  userId: number;
  userEmail: string;
  status: OrderStatus;
  currency: Currency;
  /** Region of the delivery address; null only for orders placed before regions existed. */
  deliveryRegion: string | null;
  deliveryAddress: DeliveryAddress | null;
  /** Sum of unit price x quantity. */
  subtotalMinor: number;
  discountMinor: number;
  discountType: DiscountType | null;
  discountPercent: number;
  promoCode: string | null;
  /** Amount payable after discount; payments and refunds use this. */
  totalMinor: number;
  /** Sum of successful payments (the order may be paid in parts); never above totalMinor. */
  paidMinor: number;
  /** totalMinor - paidMinor: what a further payment may cover at most. */
  outstandingMinor: number;
  /** Sum of successful refunds. */
  refundedMinor: number;
  createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
  /** Set once assembly starts; from then on the order cannot be cancelled. */
  assemblyStartedAt: Date | null;
  /**
   * Derived: cancellation is still possible (not assembled, not delivered/cancelled, no
   * operation in flight), including a repeat of a cancellation whose refunds partly failed.
   */
  cancellable: boolean;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancelledBy: number | null;
  cancellationReason: string | null;
  items: OrderItem[];
  returns: OrderReturn[];
  payments: PaymentAttempt[];
  refunds: Refund[];
}

const ORDER_SELECT = `
  SELECT o.id,
         o.user_id      AS "userId",
         u.email        AS "userEmail",
         o.status,
         o.currency,
         o.delivery_region  AS "deliveryRegion",
         CASE WHEN o.delivery_address IS NOT NULL
              THEN jsonb_build_object('region', o.delivery_region) || o.delivery_address END AS "deliveryAddress",
         o.subtotal_minor   AS "subtotalMinor",
         o.discount_minor   AS "discountMinor",
         o.discount_type    AS "discountType",
         o.discount_percent AS "discountPercent",
         o.promo_code       AS "promoCode",
         o.total_minor  AS "totalMinor",
         o.paid_minor   AS "paidMinor",
         o.total_minor - o.paid_minor AS "outstandingMinor",
         (SELECT COALESCE(sum(r.amount_minor), 0)::bigint
            FROM refunds r WHERE r.order_id = o.id AND r.status = 'succeeded') AS "refundedMinor",
         o.created_at   AS "createdAt",
         o.updated_at   AS "updatedAt",
         o.paid_at      AS "paidAt",
         o.assembly_started_at AS "assemblyStartedAt",
         (o.assembly_started_at IS NULL AND (
            o.status IN ('awaiting_payment', 'paid')
            -- a cancellation whose refunds partly failed can be repeated
            OR (o.status = 'refund_processing' AND NOT EXISTS (
                  SELECT 1 FROM refunds r WHERE r.order_id = o.id AND r.status = 'pending')))) AS cancellable,
         o.delivered_at AS "deliveredAt",
         o.cancelled_at AS "cancelledAt",
         o.cancelled_by AS "cancelledBy",
         o.cancellation_reason AS "cancellationReason",
         COALESCE((
           SELECT json_agg(json_build_object(
                    'productId',      oi.product_id,
                    'name',           oi.product_name,
                    'unitPriceMinor', oi.unit_price_minor,
                    'quantity',       oi.quantity,
                    'returnedQuantity', oi.returned_quantity,
                    'lineTotalMinor', oi.unit_price_minor * oi.quantity
                  ) ORDER BY oi.product_id)
             FROM order_items oi
            WHERE oi.order_id = o.id
         ), '[]'::json) AS items,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id',          rt.id,
                    'status',      rt.status,
                    'amountMinor', rt.amount_minor,
                    'reason',      rt.reason,
                    'createdBy',   rt.created_by,
                    'createdAt',   rt.created_at,
                    'completedAt', rt.completed_at,
                    'items', (SELECT json_agg(json_build_object(
                                       'productId',  ri.product_id,
                                       'quantity',   ri.quantity,
                                       'valueMinor', ri.value_minor) ORDER BY ri.product_id)
                                FROM order_return_items ri WHERE ri.return_id = rt.id)
                  ) ORDER BY rt.id)
             FROM order_returns rt
            WHERE rt.order_id = o.id
         ), '[]'::json) AS returns,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id',            p.id,
                    'method',        p.method,
                    'status',        p.status,
                    'currency',      p.currency,
                    'amountMinor',   p.amount_minor,
                    'cardLast4',     p.card_last4,
                    'approveUrl',    CASE WHEN p.status = 'pending' THEN p.approve_url END,
                    'failureReason', p.failure_reason,
                    'createdAt',     p.created_at
                  ) ORDER BY p.id)
             FROM payments p
            WHERE p.order_id = o.id
         ), '[]'::json) AS payments,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'id',            r.id,
                    'paymentId',     r.payment_id,
                    'returnId',      r.return_id,
                    'status',        r.status,
                    'reason',        r.reason,
                    'currency',      r.currency,
                    'amountMinor',   r.amount_minor,
                    'failureReason', r.failure_reason,
                    'createdAt',     r.created_at
                  ) ORDER BY r.id)
             FROM refunds r
            WHERE r.order_id = o.id
         ), '[]'::json) AS refunds
    FROM orders o
    JOIN users u ON u.id = o.user_id`;

/** The minimum an access decision needs to know about an order. */
export interface OrderScope {
  userId: number;
  deliveryRegion: string | null;
}

/**
 * Staff access to an order through a regional permission: only orders delivered to the
 * actor's own region. Orders without a region (placed before regions existed) match no one.
 */
export function regionalAccess(order: OrderScope, actor: AuthUser, permission: Permission): boolean {
  return hasRegionalPermission(actor, permission, order.deliveryRegion);
}

/**
 * Read access: own orders with orders:read:own, orders of the own region with
 * orders:read:region. An order the caller may not read is reported as "not found",
 * not "forbidden", so its existence is not disclosed.
 */
export function canReadOrder(order: OrderScope, actor: AuthUser): boolean {
  return (
    regionalAccess(order, actor, 'orders:read:region') ||
    (order.userId === actor.id && hasPermission(actor, 'orders:read:own'))
  );
}

/** Order as shown to a particular caller. */
export type OrderView = Omit<Order, 'payments' | 'refunds'> & Partial<Pick<Order, 'payments' | 'refunds'>>;

/**
 * Payment details are shown to the buyer and to roles with payments:read:region for
 * orders of their region. The PayPal approval link is the buyer's alone.
 */
export function presentOrder(order: Order, actor: AuthUser): OrderView {
  const isOwner = order.userId === actor.id;
  if (!isOwner && !regionalAccess(order, actor, 'payments:read:region')) {
    const { payments: _p, refunds: _r, ...rest } = order;
    return rest;
  }
  return isOwner
    ? order
    : { ...order, payments: order.payments.map((p) => ({ ...p, approveUrl: null })) };
}

export async function fetchOrder(db: Queryable, orderId: number): Promise<Order | undefined> {
  const { rows } = await db.query<Order>(`${ORDER_SELECT} WHERE o.id = $1`, [orderId]);
  return rows[0];
}

export async function getOrder(orderId: number, actor: AuthUser): Promise<OrderView> {
  const order = await fetchOrder(pool, orderId);
  if (!order || !canReadOrder(order, actor)) throw notFound('Order not found');
  return presentOrder(order, actor);
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  currency?: Currency;
  userId?: number;
  /** Delivery region; narrows the result, never widens it. */
  region?: string;
  limit: number;
  offset: number;
}

/**
 * Lists what the caller may read: their own orders (orders:read:own) and/or the orders
 * delivered to their region (orders:read:region). Filters only narrow that set further.
 */
export async function listOrders(actor: AuthUser, filter: ListOrdersFilter): Promise<OrderView[]> {
  const readOwn = hasPermission(actor, 'orders:read:own');
  // A staff member without a region sees no regional orders.
  const region = hasPermission(actor, 'orders:read:region') ? actor.region : null;
  if (!readOwn && !hasPermission(actor, 'orders:read:region')) throw forbidden();

  const { rows } = await pool.query<Order>(
    `${ORDER_SELECT}
      WHERE (($1::boolean AND o.user_id = $2) OR ($3::text IS NOT NULL AND o.delivery_region = $3))
        AND ($4::bigint IS NULL OR o.user_id = $4)
        AND ($5::text IS NULL OR o.status = $5)
        AND ($6::text IS NULL OR o.currency = $6)
        AND ($7::text IS NULL OR o.delivery_region = $7)
      ORDER BY o.id DESC
      LIMIT $8 OFFSET $9`,
    [
      readOwn,
      actor.id,
      region,
      filter.userId ?? null,
      filter.status ?? null,
      filter.currency ?? null,
      filter.region ?? null,
      filter.limit,
      filter.offset,
    ],
  );
  return rows.map((order) => presentOrder(order, actor));
}

interface CartLine {
  product_id: number;
  quantity: number;
  name: string;
  price_minor: number;
  currency: Currency;
  stock: number;
  is_active: boolean;
}

/**
 * Turns the user's cart into an order and reserves stock, atomically.
 * Product rows are locked in id order (same order everywhere) to avoid deadlocks
 * and to make concurrent checkouts of the last items serialize correctly.
 * The order takes the single currency of its items; mixed carts are refused.
 * The price (subtotal, discount, total) is computed by src/pricing.ts and frozen
 * on the order; later rule changes do not affect placed orders.
 * The delivery address is required; its region becomes the order's region, which
 * decides which staff can see and handle the order. It cannot be changed afterwards.
 */
export async function checkout(
  user: AuthUser,
  input: { promoCode?: string | null; deliveryAddress: DeliveryAddress },
): Promise<Order> {
  // Rejecting an unknown code (instead of ignoring it) tells the buyer the discount they expected won't apply.
  const promoCode = normalizePromoCode(input.promoCode);
  if (promoCode !== null && !isKnownPromoCode(promoCode)) {
    throw new AppError(422, 'invalid_promo_code', 'Unknown promo code', { promoCode });
  }
  const { region: deliveryRegion, ...addressRest } = input.deliveryAddress;
  await assertRegionExists(pool, deliveryRegion);

  return withTransaction(async (client) => {
    const { rows: lines } = await client.query<CartLine>(
      `SELECT ci.product_id, ci.quantity, p.name, p.price_minor, p.currency, p.stock, p.is_active
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = $1
        ORDER BY p.id
          FOR UPDATE`,
      [user.id],
    );

    if (lines.length === 0) {
      throw conflict('cart_empty', 'Cart is empty');
    }

    // Validated under the product row locks, so a concurrent currency change cannot slip in.
    const currencies = new Set(lines.map((l) => l.currency));
    if (currencies.size > 1) {
      throw conflict(
        'mixed_currencies',
        'An order cannot contain items priced in different currencies',
        lines.map((l) => ({ productId: l.product_id, name: l.name, currency: l.currency })),
      );
    }
    const currency = lines[0].currency;

    const problems = lines
      .filter((l) => !l.is_active || l.stock < l.quantity)
      .map((l) => ({
        productId: l.product_id,
        name: l.name,
        requested: l.quantity,
        available: l.is_active ? l.stock : 0,
      }));
    if (problems.length > 0) {
      throw conflict('insufficient_stock', 'Some items are not available in the requested quantity', problems);
    }

    const subtotal = lines.reduce((sum, l) => sum + l.price_minor * l.quantity, 0);
    if (!Number.isSafeInteger(subtotal)) {
      throw new AppError(422, 'order_too_large', 'Order total is too large');
    }
    const pricing = priceOrder(subtotal, currency, promoCode);

    const { rows: orderRows } = await client.query<{ id: number }>(
      `INSERT INTO orders (user_id, status, currency, subtotal_minor, discount_minor,
                           discount_type, discount_percent, promo_code, total_minor,
                           delivery_region, delivery_address)
       VALUES ($1, 'awaiting_payment', $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       RETURNING id`,
      [
        user.id,
        currency,
        pricing.subtotalMinor,
        pricing.discountMinor,
        pricing.discountType,
        pricing.discountPercent,
        pricing.promoCode,
        pricing.totalMinor,
        deliveryRegion,
        JSON.stringify(addressRest),
      ],
    );
    const orderId = orderRows[0].id;

    const productIds = lines.map((l) => l.product_id);
    const quantities = lines.map((l) => l.quantity);

    await client.query(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price_minor, quantity)
       SELECT $1, t.product_id, t.name, t.price, t.quantity
         FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::int[])
              AS t(product_id, name, price, quantity)`,
      [orderId, productIds, lines.map((l) => l.name), lines.map((l) => l.price_minor), quantities],
    );

    await client.query(
      `UPDATE products p
          SET stock = p.stock - v.quantity,
              updated_at = now()
         FROM unnest($1::bigint[], $2::int[]) AS v(product_id, quantity)
        WHERE p.id = v.product_id`,
      [productIds, quantities],
    );

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);

    return (await fetchOrder(client, orderId))!;
  });
}

export function statusConflict(status: OrderStatus): AppError {
  switch (status) {
    case 'paid':
      return conflict('order_already_paid', 'Order is already paid');
    case 'cancelled':
      return conflict('order_cancelled', 'Order is cancelled');
    case 'payment_processing':
      return conflict('payment_in_progress', 'A payment for this order is in progress');
    case 'refund_processing':
      return conflict('refund_in_progress', 'The order is being cancelled and refunded');
    case 'delivered':
      return conflict('order_delivered', 'Order has already been delivered');
    default:
      return conflict('invalid_order_state', `Order is in state ${status}`);
  }
}

export const assemblyStartedConflict = () =>
  conflict('assembly_started', 'Order assembly has started; the order can no longer be cancelled');

/**
 * Marks that assembly has started. One-way; allowed for unpaid and paid orders
 * (and during a payment attempt, which moves no stock). Not allowed while a
 * cancellation refund is in flight: that cancellation was accepted first.
 * Locking the order row serializes it with cancellation, which locks the same row.
 * Staff act only on orders of their region (others are "not found").
 */
export async function startAssembly(orderId: number, actor: AuthUser): Promise<Order> {
  return withTransaction(async (client) => {
    const order = await lockForStaff(client, orderId, actor, 'orders:assemble');
    if (order.assemblyStartedAt) throw conflict('assembly_already_started', 'Assembly has already started');
    if (!['awaiting_payment', 'payment_processing', 'paid'].includes(order.status)) {
      throw statusConflict(order.status);
    }
    await client.query(
      `UPDATE orders SET assembly_started_at = now(), updated_at = now() WHERE id = $1`,
      [orderId],
    );
    return (await fetchOrder(client, orderId))!;
  });
}

/** Admin of the order's region marks a paid, assembled order as delivered. Final state. */
export async function markDelivered(orderId: number, actor: AuthUser): Promise<Order> {
  return withTransaction(async (client) => {
    const order = await lockForStaff(client, orderId, actor, 'orders:deliver');
    if (order.status === 'awaiting_payment') {
      throw conflict('order_not_paid', 'Only fully paid orders can be delivered');
    }
    if (order.status !== 'paid') throw statusConflict(order.status);
    if (!order.assemblyStartedAt) {
      throw conflict('assembly_not_started', 'Start assembly before delivering the order');
    }
    await client.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1`,
      [orderId],
    );
    return (await fetchOrder(client, orderId))!;
  });
}

/** Locks the order for a staff action allowed only within the actor's region. */
async function lockForStaff(
  client: Queryable,
  orderId: number,
  actor: AuthUser,
  permission: Permission,
): Promise<OrderScope & { status: OrderStatus; assemblyStartedAt: Date | null }> {
  const { rows } = await client.query<OrderScope & { status: OrderStatus; assemblyStartedAt: Date | null }>(
    `SELECT user_id AS "userId", delivery_region AS "deliveryRegion", status,
            assembly_started_at AS "assemblyStartedAt"
       FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  const order = rows[0];
  if (!order || !regionalAccess(order, actor, permission)) throw notFound('Order not found');
  return order;
}
