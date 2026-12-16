import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { conflict, notFound } from '../errors';
import { asyncHandler, idSchema, parse } from '../http';
import { authenticate, currentUser } from '../middleware/auth';

const setQuantitySchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
});

interface CartRow {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  stock: number;
  isActive: boolean;
}

async function loadCart(userId: number) {
  const { rows } = await pool.query<CartRow>(
    `SELECT p.id            AS "productId",
            p.name,
            p.price_kopecks AS "priceKopecks",
            ci.quantity,
            p.stock,
            p.is_active     AS "isActive"
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
      WHERE ci.user_id = $1
      ORDER BY ci.added_at, p.id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.productId,
    name: r.name,
    unitPriceKopecks: r.priceKopecks,
    quantity: r.quantity,
    lineTotalKopecks: r.priceKopecks * r.quantity,
    // Prices and availability are current, not reserved: the final check happens at checkout.
    available: r.isActive && r.stock >= r.quantity,
  }));
  const totalKopecks = items.reduce((sum, i) => sum + i.lineTotalKopecks, 0);
  return { items, totalKopecks };
}

export const cartRouter = Router();
cartRouter.use(authenticate);

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await loadCart(currentUser(req).id));
  }),
);

/** Sets the quantity of a product in the cart (adds it if missing). */
cartRouter.put(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = parse(idSchema, req.params.productId);
    const { quantity } = parse(setQuantitySchema, req.body);

    const { rows } = await pool.query<{ stock: number }>(
      'SELECT stock FROM products WHERE id = $1 AND is_active',
      [productId],
    );
    if (!rows[0]) throw notFound('Product not found');
    if (rows[0].stock < quantity) {
      throw conflict('insufficient_stock', 'Not enough items in stock', {
        productId,
        requested: quantity,
        available: rows[0].stock,
      });
    }

    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, quantity],
    );
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = parse(idSchema, req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [user.id, productId]);
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    res.json(await loadCart(user.id));
  }),
);
