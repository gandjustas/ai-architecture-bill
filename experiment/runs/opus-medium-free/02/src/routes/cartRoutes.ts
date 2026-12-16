import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, notFound } from '../errors';
import { AuthedRequest, requireAuth, requireRole } from '../auth';

const router = Router();
router.use(requireAuth, requireRole('customer'));

const productIdParam = z.coerce.number().int().positive();
const quantitySchema = z.object({ quantity: z.number().int().min(1).max(1000) });

async function loadCart(userId: number) {
  const result = await pool.query<{
    productId: number;
    name: string;
    priceKopecks: number;
    quantity: number;
    stock: number;
    isActive: boolean;
  }>(
    `SELECT p.id AS "productId", p.name, p.price_kopecks AS "priceKopecks",
            c.quantity, p.stock, p.is_active AS "isActive"
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1
     ORDER BY c.added_at, p.id`,
    [userId],
  );
  const items = result.rows.map((row) => ({
    ...row,
    lineTotalKopecks: row.priceKopecks * row.quantity,
    available: row.isActive && row.stock >= row.quantity,
  }));
  const totalKopecks = items.reduce((sum, i) => sum + i.lineTotalKopecks, 0);
  return { items, totalKopecks };
}

router.get(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    res.json(await loadCart(req.user.id));
  }),
);

// Установить количество товара в корзине (добавить или изменить).
router.put(
  '/items/:productId',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const productId = productIdParam.parse(req.params.productId);
    const { quantity } = quantitySchema.parse(req.body);
    const product = await pool.query('SELECT id FROM products WHERE id = $1 AND is_active', [productId]);
    if (!product.rows[0]) throw notFound('Product not found');
    // Остаток здесь не резервируется: он проверяется и списывается при оформлении заказа.
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [req.user.id, productId, quantity],
    );
    res.json(await loadCart(req.user.id));
  }),
);

router.delete(
  '/items/:productId',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const productId = productIdParam.parse(req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [req.user.id, productId]);
    res.json(await loadCart(req.user.id));
  }),
);

router.delete(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.id]);
    res.status(204).end();
  }),
);

export default router;
