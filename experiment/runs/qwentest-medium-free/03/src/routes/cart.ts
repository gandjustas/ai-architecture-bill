import { Router } from 'express';
import { pool } from '../db';
import { HttpError } from '../errors';
import { currentUser, requireAuth } from '../auth';
import { requireId, requireInt } from '../validation';

export const cartRouter = Router();

cartRouter.use(requireAuth);

cartRouter.get('/', async (req, res) => {
  const user = currentUser(req);
  const { rows } = await pool.query(
    `SELECT c.product_id, p.name, p.price_kopecks, p.currency, c.quantity, p.stock
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1 ORDER BY c.product_id`,
    [user.id]
  );
  res.json({
    items: rows.map((r) => ({
      productId: r.product_id,
      name: r.name,
      priceKopecks: r.price_kopecks,
      currency: r.currency,
      quantity: r.quantity,
      stock: r.stock,
    })),
  });
});

cartRouter.post('/items', async (req, res) => {
  const user = currentUser(req);
  const productId = requireId(req.body?.productId, 'productId');
  const quantity = requireInt(req.body?.quantity, 'quantity', 1);
  const product = await pool.query('SELECT id FROM products WHERE id = $1', [productId]);
  if (product.rows.length === 0) throw new HttpError(404, 'product not found');
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id)
     DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [user.id, productId, quantity]
  );
  res.status(201).json({ productId, quantity: await cartQuantity(user.id, productId) });
});

cartRouter.patch('/items/:productId', async (req, res) => {
  const user = currentUser(req);
  const productId = requireId(req.params.productId, 'productId');
  const quantity = requireInt(req.body?.quantity, 'quantity', 1);
  const { rowCount } = await pool.query(
    'UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND product_id = $2',
    [user.id, productId, quantity]
  );
  if (!rowCount) throw new HttpError(404, 'product not in cart');
  res.json({ productId, quantity });
});

cartRouter.delete('/items/:productId', async (req, res) => {
  const user = currentUser(req);
  const productId = requireId(req.params.productId, 'productId');
  const { rowCount } = await pool.query(
    'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [user.id, productId]
  );
  if (!rowCount) throw new HttpError(404, 'product not in cart');
  res.status(204).end();
});

cartRouter.delete('/', async (req, res) => {
  const user = currentUser(req);
  await pool.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  res.status(204).end();
});

async function cartQuantity(userId: number, productId: number): Promise<number> {
  const { rows } = await pool.query(
    'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, productId]
  );
  return rows[0].quantity;
}