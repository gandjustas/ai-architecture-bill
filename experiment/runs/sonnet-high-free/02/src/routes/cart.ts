import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requireRole } from '../auth';
import { pool } from '../db';
import { asyncHandler, HttpError } from '../errors';
import { idParam } from './common';

export const cartRouter = Router();

// Корзина есть только у покупателя.
cartRouter.use(authenticate, requireRole('customer'));

const quantity = z.number().int().min(1).max(1000);
const addBody = z.object({ productId: idParam, quantity: quantity.default(1) });
const setBody = z.object({ quantity });

async function loadCart(userId: number) {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.price_kopecks, p.stock, p.is_active, ci.quantity
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.added_at, p.id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.id,
    name: r.name,
    priceKopecks: r.price_kopecks,
    quantity: r.quantity,
    lineTotalKopecks: r.price_kopecks * r.quantity,
    available: r.is_active ? r.stock : 0,
  }));
  const totalKopecks = items.reduce((sum, i) => sum + i.lineTotalKopecks, 0);
  return { items, totalKopecks };
}

/** Проверка, что товар доступен и его хватает для желаемого количества. */
async function assertAvailable(productId: number, wanted: number): Promise<void> {
  const { rows } = await pool.query('SELECT stock, is_active FROM products WHERE id = $1', [productId]);
  const p = rows[0];
  if (!p || !p.is_active) throw new HttpError(404, 'product_not_found', 'Товар не найден');
  if (p.stock < wanted) {
    throw new HttpError(409, 'insufficient_stock', `На складе доступно только ${p.stock} шт.`, {
      productId,
      available: p.stock,
    });
  }
}

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await loadCart(currentUser(req).id));
  }),
);

/** Добавить товар (количество суммируется с уже лежащим в корзине). */
cartRouter.post(
  '/items',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const { productId, quantity: qty } = addBody.parse(req.body);

    const existing = await pool.query(
      'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [user.id, productId],
    );
    const total = (existing.rows[0]?.quantity ?? 0) + qty;
    if (total > 1000) throw new HttpError(400, 'quantity_too_large', 'Не более 1000 шт. одного товара');
    await assertAvailable(productId, total);

    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, total],
    );
    res.status(201).json(await loadCart(user.id));
  }),
);

/** Установить количество товара в корзине. */
cartRouter.put(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = idParam.parse(req.params.productId);
    const { quantity: qty } = setBody.parse(req.body);
    await assertAvailable(productId, qty);
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, qty],
    );
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = idParam.parse(req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [user.id, productId]);
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [currentUser(req).id]);
    res.status(204).end();
  }),
);
