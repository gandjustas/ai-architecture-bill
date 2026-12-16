import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireBuyer, AuthedRequest } from '../middleware/auth.js';
import { badRequest, notFound } from '../errors.js';

export const cartRouter = Router();
cartRouter.use(requireAuth, requireBuyer);

async function getCart(userId: number) {
  const result = await pool.query(
    `SELECT ci.id, ci.product_id, ci.quantity, p.name, p.price_kopecks, p.stock, p.description, p.currency,
            (ci.quantity * p.price_kopecks) AS line_total_kopecks
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
      WHERE ci.user_id = $1
      ORDER BY ci.id`,
    [userId],
  );
  const items = result.rows;
  const total = items.reduce((sum, it) => sum + Number(it.line_total_kopecks), 0);
  const currencies = [...new Set(items.map((it) => it.currency))];
  return { items, total_kopecks: total, currency: currencies.length ? currencies[0] : null };
}

cartRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const cart = await getCart(req.user!.id);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});

cartRouter.post('/', async (req: AuthedRequest, res, next) => {
  try {
    const productId = Number(req.body?.product_id);
    const quantity = Number(req.body?.quantity);
    if (!Number.isInteger(productId) || productId <= 0) throw badRequest('Укажите корректный product_id');
    if (!Number.isInteger(quantity) || quantity <= 0) throw badRequest('quantity должен быть целым числом > 0');

    const product = await pool.query('SELECT id, stock, currency FROM products WHERE id = $1', [productId]);
    if (!product.rowCount) throw notFound('Товар не найден');

    // Мешать товары в разных валютах в одной корзине нельзя
    const cartCurrencies = await pool.query(
      `SELECT DISTINCT p.currency FROM cart_items ci JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = $1 AND ci.product_id <> $2`,
      [req.user!.id, productId],
    );
    for (const row of cartCurrencies.rows) {
      if (row.currency !== product.rows[0].currency) {
        throw badRequest('Нельзя смешивать товары разных валют в одной корзине');
      }
    }

    const existing = await pool.query(
      'SELECT id, quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [req.user!.id, productId],
    );
    const newQty = (existing.rowCount ? Number(existing.rows[0].quantity) : 0) + quantity;
    if (newQty > Number(product.rows[0].stock)) {
      throw badRequest(`Недостаточно остатка (доступно ${product.rows[0].stock})`);
    }

    if (existing.rowCount) {
      await pool.query('UPDATE cart_items SET quantity = $1 WHERE id = $2', [newQty, existing.rows[0].id]);
    } else {
      await pool.query('INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)', [
        req.user!.id,
        productId,
        quantity,
      ]);
    }
    const cart = await getCart(req.user!.id);
    res.status(existing.rowCount ? 200 : 201).json(cart);
  } catch (err) {
    next(err);
  }
});

cartRouter.patch('/:productId', async (req: AuthedRequest, res, next) => {
  try {
    const productId = Number(req.params.productId);
    const quantity = Number(req.body?.quantity);
    if (!Number.isInteger(productId) || productId <= 0) throw badRequest('Некорректный product_id');
    if (!Number.isInteger(quantity) || quantity < 0) throw badRequest('quantity должен быть целым числом >= 0');

    const existing = await pool.query(
      'SELECT id FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [req.user!.id, productId],
    );
    if (!existing.rowCount) throw notFound('Товар не найден в корзине');

    if (quantity === 0) {
      await pool.query('DELETE FROM cart_items WHERE id = $1', [existing.rows[0].id]);
      const cart = await getCart(req.user!.id);
      return res.json(cart);
    }

    const product = await pool.query('SELECT id, stock FROM products WHERE id = $1', [productId]);
    if (!product.rowCount) throw notFound('Товар не найден');
    if (quantity > Number(product.rows[0].stock)) {
      throw badRequest(`Недостаточно остатка (доступно ${product.rows[0].stock})`);
    }

    await pool.query('UPDATE cart_items SET quantity = $1 WHERE id = $2', [quantity, existing.rows[0].id]);
    const cart = await getCart(req.user!.id);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});

cartRouter.delete('/:productId', async (req: AuthedRequest, res, next) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) throw badRequest('Некорректный product_id');
    const result = await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2 RETURNING id', [
      req.user!.id,
      productId,
    ]);
    if (!result.rowCount) throw notFound('Товар не найден в корзине');
    const cart = await getCart(req.user!.id);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});
