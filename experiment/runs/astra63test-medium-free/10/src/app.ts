import express, { ErrorRequestHandler } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { adminOnly, authenticate, authRoutes } from './auth';
import { ApiError, transaction } from './db';
import { cart, changeStatus, checkout, lockCart, orders, payOrder, refundItems, startAssembly } from './orders';
import { paymentSchema } from './payments';
import { currencySchema } from './money';
import { addressSchema, orderScope, permissions, scopeParams } from './access';

const positive = z.int().positive().max(2147483647);
const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(positive);
const product = z.strictObject({
  name: z.string().trim().min(1).max(200),
  priceKopecks: positive,
  currency: currencySchema.optional(),
  stock: z.int().min(0).max(2147483647)
});
const fields = 'id,name,price_kopecks AS "priceKopecks",currency,stock::float8 AS stock';

export function createApp(pool: Pool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  authRoutes(app, pool);

  app.get('/products', async (_req, res) => {
    res.json((await pool.query(`SELECT ${fields} FROM products ORDER BY id`)).rows);
  });

  app.use(authenticate(pool));
  app.get('/payments', async (_req, res) => {
    if (!permissions[res.locals.user.role].viewPayments) throw new ApiError(403, 'Нет доступа к платежам');
    const { rows } = await pool.query(
      `SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method AS "paymentMethod",
              p.amount_kopecks AS "amountKopecks", o.currency,
              p.status
       FROM payment_balances p JOIN orders o ON o.id=p.order_id
       WHERE o.delivery_region=$1 ORDER BY p.id DESC`, [res.locals.user.region]);
    res.json(rows.map(row => ({ ...row, amountKopecks: Number(row.amountKopecks) })));
  });
  app.post('/products', adminOnly, async (req, res) => {
    const { name, priceKopecks, stock, currency = 'RUB' } = product.parse(req.body);
    const { rows } = await pool.query(
      `INSERT INTO products(name,price_kopecks,stock,currency) VALUES ($1,$2,$3,$4) RETURNING ${fields}`,
      [name, priceKopecks, stock, currency]);
    res.status(201).json(rows[0]);
  });
  app.patch('/products/:id', adminOnly, async (req, res) => {
    const id = pathId.parse(req.params.id);
    const { name, priceKopecks, stock, currency } = product.partial().refine(v => Object.keys(v).length > 0).parse(req.body);
    const { rows } = await pool.query(
      `UPDATE products SET name=coalesce($1,name),price_kopecks=coalesce($2,price_kopecks),
       stock=coalesce($3,stock),currency=coalesce($4,currency) WHERE id=$5 RETURNING ${fields}`,
      [name, priceKopecks, stock, currency, id]);
    if (!rows.length) throw new ApiError(404, 'Товар не найден');
    res.json(rows[0]);
  });

  app.get('/cart', async (_req, res) => {
    res.json(await cart(pool, res.locals.user.id));
  });

  app.put('/cart/items/:id', async (req, res) => {
    const id = pathId.parse(req.params.id);
    const { quantity } = z.strictObject({ quantity: positive }).parse(req.body);
    const userId = res.locals.user.id;
    res.json(await transaction(pool, async db => {
      await lockCart(db, userId);
      const { rows } = await db.query('SELECT stock FROM products WHERE id=$1', [id]);
      if (!rows.length) throw new ApiError(404, 'Товар не найден');
      if (quantity > Number(rows[0].stock)) throw new ApiError(409, 'Недостаточно товара');
      await db.query(`INSERT INTO cart_items(user_id,product_id,quantity) VALUES ($1,$2,$3)
                      ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity`,
                     [userId, id, quantity]);
      return cart(db, userId);
    }));
  });
  app.delete('/cart/items/:id', async (req, res) => {
    const id = pathId.parse(req.params.id);
    const userId = res.locals.user.id;
    await transaction(pool, async db => {
      await lockCart(db, userId);
      await db.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [userId, id]);
    });
    res.sendStatus(204);
  });

  app.post('/orders', async (req, res) => {
    const { promoCode, deliveryAddress } = z.strictObject({
      deliveryAddress: addressSchema,
      promoCode: z.literal('SALE20').optional()
    }).parse(req.body);
    res.status(201).json(await checkout(pool, res.locals.user, deliveryAddress, promoCode));
  });
  app.get('/orders', async (_req, res) => {
    res.json(await orders(pool, res.locals.user));
  });
  app.get('/orders/:id', async (req, res) => {
    res.json(await orders(pool, res.locals.user, pathId.parse(req.params.id)));
  });
  app.post('/orders/:id/pay', async (req, res) => {
    const payment = paymentSchema.parse(req.body);
    res.json(await payOrder(pool, res.locals.user, pathId.parse(req.params.id), payment));
  });
  app.post('/orders/:id/refunds', async (req, res) => {
    const { items, reason } = z.strictObject({
      items: z.array(z.strictObject({ productId: positive, quantity: positive })).min(1),
      reason: z.string().trim().min(1).regex(/^[^\0]+$/).default('Возврат товара')
    }).parse(req.body);
    res.json(await refundItems(pool, res.locals.user, pathId.parse(req.params.id), items, reason));
  });
  app.post('/orders/:id/cancel', async (req, res) => {
    const { reason } = z.strictObject({ reason: z.string().trim().min(1).regex(/^[^\0]+$/) }).parse(req.body);
    res.json(await changeStatus(pool, res.locals.user, pathId.parse(req.params.id), { status: 'cancelled', reason }));
  });
  app.post('/orders/:id/start-assembly', adminOnly, async (req, res) => {
    res.json(await startAssembly(pool, res.locals.user, pathId.parse(req.params.id)));
  });
  app.post('/orders/:id/deliver', adminOnly, async (req, res) => {
    res.json(await changeStatus(pool, res.locals.user, pathId.parse(req.params.id), { status: 'delivered' }));
  });
  app.get('/notifications', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT order_id AS "orderId", message, cancellation_reason AS reason, sent_at AS "sentAt"
       FROM cancellation_notifications JOIN orders o ON o.id=order_id
       WHERE ${orderScope} ORDER BY sent_at DESC`, scopeParams(res.locals.user, true));
    res.json(rows);
  });

  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ApiError) res.status(error.status).json({ error: error.message });
    else if (error instanceof z.ZodError || error.status === 400) res.status(400).json({ error: 'Некорректные данные' });
    else if (error.status === 413) res.status(413).json({ error: 'Слишком большой запрос' });
    else {
      console.error(error);
      res.status(500).json({ error: 'Ошибка сервера' });
    }
  };
  app.use(errors);
  return app;
}
