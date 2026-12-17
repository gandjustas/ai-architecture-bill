import express from 'express';
import { authRouter } from './routes/auth';
import { productsRouter } from './routes/products';
import { cartRouter } from './routes/cart';
import { ordersRouter } from './routes/orders';
import { query } from './db';
import { requireAdmin } from './middleware/auth';
import { asyncHandler } from './utils/asyncHandler';
import { errorHandler, notFound } from './middleware/errors';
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

  // Admin: all orders.
  const adminRouter = express.Router();
  adminRouter.use(requireAdmin);
  adminRouter.get(
    '/orders',
    asyncHandler(async (_req, res) => {
      const result = await query(
        `SELECT o.id, o.user_id, o.status, o.total_cents, o.created_at,
                o.paid_at, o.cancelled_at, o.payment_method,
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
         ORDER BY o.created_at DESC, o.id DESC`,
      );
      res.json({ orders: result.rows.map(serializeOrder) });
    }),
  );
  app.use('/api/admin', adminRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}