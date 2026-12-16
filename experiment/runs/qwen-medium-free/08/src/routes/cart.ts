import { Router } from 'express';
import { pool } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { authenticate, currentUser } from '../middleware/auth';
import { Currency } from '../types';
import { asId, asInt } from '../validate';

export const cartRouter = Router();

cartRouter.use(authenticate);

interface CartItemRow {
  product_id: number;
  name: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
  quantity: number;
}

async function getCart(userId: number) {
  const { rows } = await pool.query<CartItemRow>(
    `SELECT ci.product_id, p.name, p.price_kopecks, p.currency, p.stock, ci.quantity
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.product_id`,
    [userId]
  );
  const totals: Partial<Record<Currency, number>> = {};
  for (const item of rows) {
    totals[item.currency] =
      (totals[item.currency] ?? 0) + item.price_kopecks * item.quantity;
  }
  return { items: rows, totals_kopecks: totals };
}

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await getCart(currentUser(req).id));
  })
);

cartRouter.put(
  '/items',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = asId(req.body?.product_id, 'product_id');
    const quantity = asInt(req.body?.quantity, 'quantity', 1, 1_000_000);

    const { rows: products } = await pool.query(
      'SELECT id, stock FROM products WHERE id = $1',
      [productId]
    );
    if (!products[0]) {
      throw new ApiError(404, 'Товар не найден');
    }
    if (quantity > products[0].stock) {
      throw new ApiError(409, 'Запрошенное количество превышает остаток на складе');
    }

    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, quantity]
    );
    res.json(await getCart(user.id));
  })
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = asId(req.params.productId, 'product_id');
    await pool.query(
      'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [user.id, productId]
    );
    res.json(await getCart(user.id));
  })
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    res.json(await getCart(user.id));
  })
);
