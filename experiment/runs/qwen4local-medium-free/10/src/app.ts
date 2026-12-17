import express from 'express';
import { authRouter } from './routes/auth';
import { productsRouter } from './routes/products';
import { cartRouter } from './routes/cart';
import { ordersRouter } from './routes/orders';
import { query } from './db';
import { requireAdmin, requireAuth, requireRole } from './middleware/auth';
import { asyncHandler } from './utils/asyncHandler';
import { errorHandler, notFound } from './middleware/errors';
import { HttpError, parseId } from './utils/http';
import { normalizeRegion } from './utils/region';
import { serializeOrder } from './routes/orders';

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);

  // Admin & manager: all orders. Only admin: deliver, role management.
  const adminRouter = express.Router();
  adminRouter.use(requireAuth);
  adminRouter.get(
    '/orders',
    requireRole('admin', 'manager'),
    asyncHandler(async (req, res) => {
      // Managers and administrators see only orders in their own region.
      const region = req.user!.region;
      if (!region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      const result = await query(
        `SELECT o.id, o.user_id, o.status, o.total_cents, o.base_total_cents,
                o.discount_cents, o.promo_code, o.currency, o.created_at,
                o.paid_at, o.cancelled_at, o.delivered_at, o.assembly_started,
                o.assembly_started_at, o.cancel_reason,
                o.delivery_region, o.delivery_address,
                (SELECT COALESCE(
                   json_agg(
                     json_build_object(
                       'id', p.id, 'method', p.method,
                       'amount_cents', p.amount_cents, 'currency', p.currency,
                       'status', p.status, 'provider_id', p.provider_id,
                       'refund_id', p.refund_id, 'refunded_at', p.refunded_at,
                       'refunded_cents', p.refunded_cents,
                       'created_at', p.created_at
                     ) ORDER BY p.id
                   ) FILTER (WHERE p.id IS NOT NULL), '[]')
                 FROM payments p WHERE p.order_id = o.id) AS payments,
                (SELECT COALESCE(
                   json_agg(
                     json_build_object(
                       'id', rf.id, 'amount_cents', rf.amount_cents,
                       'currency', rf.currency, 'reason', rf.reason,
                       'status', rf.status, 'created_by', rf.created_by,
                       'created_at', rf.created_at
                     ) ORDER BY rf.id
                   ) FILTER (WHERE rf.id IS NOT NULL), '[]')
                 FROM refunds rf WHERE rf.order_id = o.id) AS refunds,
                (SELECT COALESCE(
                   json_agg(
                     json_build_object(
                       'product_id', oi.product_id,
                       'title', oi.title,
                       'unit_price_cents', oi.unit_price_cents,
                       'quantity', oi.quantity
                     ) ORDER BY oi.id
                   ) FILTER (WHERE oi.id IS NOT NULL), '[]')
                 FROM order_items oi WHERE oi.order_id = o.id) AS items
         FROM orders o
         WHERE o.delivery_region = $1
         ORDER BY o.created_at DESC, o.id DESC`,
        [region],
      );
      res.json({ orders: result.rows.map(serializeOrder) });
    }),
  );

  // Admin marks a paid order as delivered (only in the admin's own region).
  adminRouter.post(
    '/orders/:id/deliver',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      const region = req.user!.region;
      if (!region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      const result = await query(
        `UPDATE orders
         SET status = 'delivered', delivered_at = now()
         WHERE id = $1 AND status = 'paid' AND delivery_region = $2
         RETURNING id`,
        [id, region],
      );
      if (!result.rowCount) {
        const existing = await query(
          'SELECT id, status, delivery_region FROM orders WHERE id = $1',
          [id],
        );
        if (!existing.rows[0]) throw new HttpError(404, 'Order not found');
        if (existing.rows[0].delivery_region !== region) {
          throw new HttpError(403, 'Order is outside your region');
        }
        throw new HttpError(
          409,
          `Only paid orders can be marked as delivered (current status: "${existing.rows[0].status}")`,
        );
      }
      res.json({ message: 'Order marked as delivered', orderId: id });
    }),
  );

  // Manager/admin starts order assembly (warehouse stage), only within
  // their own region. After assembly has started, the order can no longer
  // be cancelled.
  adminRouter.post(
    '/orders/:id/start-assembly',
    requireRole('admin', 'manager'),
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      const region = req.user!.region;
      if (!region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      const result = await query(
        `UPDATE orders
         SET assembly_started = true, assembly_started_at = now()
         WHERE id = $1
           AND status IN ('pending_payment', 'paid')
           AND assembly_started = false
           AND delivery_region = $2
         RETURNING id`,
        [id, region],
      );
      if (!result.rowCount) {
        const existing = await query(
          'SELECT id, status, assembly_started, delivery_region FROM orders WHERE id = $1',
          [id],
        );
        if (!existing.rows[0]) throw new HttpError(404, 'Order not found');
        if (existing.rows[0].delivery_region !== region) {
          throw new HttpError(403, 'Order is outside your region');
        }
        if (existing.rows[0].assembly_started) {
          throw new HttpError(409, 'Assembly has already started');
        }
        throw new HttpError(
          409,
          `Assembly can only be started for unpaid or paid orders (current status: "${existing.rows[0].status}")`,
        );
      }
      res.json({ message: 'Assembly started', orderId: id });
    }),
  );

  // Admin changes a user's role (buyer / manager / support / admin).
  adminRouter.patch(
    '/users/:id/role',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      const role = req.body?.role;
      const allowed = ['buyer', 'manager', 'support', 'admin'];
      if (!allowed.includes(role)) {
        throw new HttpError(
          400,
          `Field "role" must be one of: ${allowed.join(', ')}`,
        );
      }
      if (id === req.user!.id) {
        throw new HttpError(400, 'You cannot change your own role');
      }
      const result = await query(
        'UPDATE users SET role = $1 WHERE id = $2 RETURNING id, email, name, role',
        [role, id],
      );
      if (!result.rowCount) throw new HttpError(404, 'User not found');
      res.json({
        user: {
          id: Number(result.rows[0].id),
          email: result.rows[0].email,
          name: result.rows[0].name,
          role: result.rows[0].role,
        },
      });
    }),
  );

  // Admin assigns a region to a user. Managers/administrators/support see
  // and act only on orders within their own region.
  adminRouter.patch(
    '/users/:id/region',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const id = parseId(req.params.id);
      const region = normalizeRegion(req.body?.region);
      const result = await query(
        'UPDATE users SET region = $1 WHERE id = $2 RETURNING id, email, name, role, region',
        [region, id],
      );
      if (!result.rowCount) throw new HttpError(404, 'User not found');
      res.json({
        user: {
          id: Number(result.rows[0].id),
          email: result.rows[0].email,
          name: result.rows[0].name,
          role: result.rows[0].role,
          region: result.rows[0].region,
        },
      });
    }),
  );
  app.use('/api/admin', adminRouter);

  // Support (and admin): view payments. Support cannot refund.
  const supportRouter = express.Router();
  supportRouter.use(requireAuth, requireRole('support', 'admin'));
  supportRouter.get(
    '/payments',
    asyncHandler(async (req, res) => {
      // Support sees payments only for orders in their own region.
      const region = req.user!.region;
      if (!region) {
        throw new HttpError(403, 'Region is not assigned to your account');
      }
      const result = await query(
        `SELECT p.id, p.order_id, o.user_id, u.email AS buyer_email,
                o.status AS order_status, o.total_cents,
                p.method, p.amount_cents, p.currency, p.status,
                p.provider_id, p.refund_id, p.refunded_at, p.refunded_cents,
                p.created_at
         FROM payments p
         JOIN orders o ON o.id = p.order_id
         JOIN users u ON u.id = o.user_id
         WHERE o.delivery_region = $1
         ORDER BY p.created_at DESC, p.id DESC`,
        [region],
      );
      res.json({
        payments: result.rows.map((row) => ({
          paymentId: Number(row.id),
          orderId: Number(row.order_id),
          buyerId: Number(row.user_id),
          buyerEmail: row.buyer_email,
          orderStatus: row.order_status,
          orderTotalCents: Number(row.total_cents),
          method: row.method,
          amountCents: Number(row.amount_cents),
          currency: row.currency,
          status: row.status,
          providerId: row.provider_id,
          refundId: row.refund_id,
          refundedAt: row.refunded_at,
          refundedCents: Number(row.refunded_cents),
          createdAt: row.created_at,
        })),
      });
    }),
  );
  app.use('/api/support', supportRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}