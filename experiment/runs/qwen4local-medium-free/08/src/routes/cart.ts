import { Router } from 'express';
import { query } from '../db';
import { HttpError, parseId, parseIntField } from '../utils/http';
import { asyncHandler } from '../utils/asyncHandler';
import { requireAuth } from '../middleware/auth';

export const cartRouter = Router();

cartRouter.use(requireAuth);

interface CartItemRow {
  product_id: number;
  title: string;
  quantity: number;
  price_cents: string | number;
  currency: string;
  stock: number;
}

function serializeCartItem(row: CartItemRow) {
  const unitPriceCents = Number(row.price_cents);
  const quantity = Number(row.quantity);
  return {
    productId: Number(row.product_id),
    title: row.title,
    quantity,
    unitPriceCents,
    currency: row.currency,
    stock: Number(row.stock),
    subtotalCents: unitPriceCents * quantity,
  };
}

// GET /api/cart
cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const result = await query(
      `SELECT ci.product_id, p.title, ci.quantity, p.price_cents, p.currency, p.stock
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY ci.id`,
      [req.user!.id],
    );
    const items = result.rows.map(serializeCartItem);
    // The cart may contain products in different currencies, but a single
    // order must be in one currency only (enforced at checkout).
    const totalsByCurrency: Record<string, number> = {};
    for (const item of items) {
      totalsByCurrency[item.currency] =
        (totalsByCurrency[item.currency] ?? 0) + item.subtotalCents;
    }
    res.json({ items, totalsByCurrency });
  }),
);

async function getProduct(productId: number) {
  const result = await query(
    'SELECT id, title, price_cents, stock FROM products WHERE id = $1',
    [productId],
  );
  if (!result.rows[0]) throw new HttpError(404, 'Product not found');
  return result.rows[0];
}

async function getCartQuantity(userId: number, productId: number): Promise<number> {
  const result = await query(
    'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, productId],
  );
  return result.rows[0] ? Number(result.rows[0].quantity) : 0;
}

// POST /api/cart { productId, quantity } — add to cart (upsert, increases quantity)
cartRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const productId = parseId(req.body?.productId, 'productId');
    const quantity = parseIntField(req.body?.quantity, 'quantity');
    if (quantity <= 0) throw new HttpError(400, 'Quantity must be positive');

    const product = await getProduct(productId);
    const alreadyInCart = await getCartQuantity(userId, productId);
    if (alreadyInCart + quantity > Number(product.stock)) {
      throw new HttpError(
        409,
        `Not enough stock: ${product.stock} available, ${alreadyInCart} already in cart`,
      );
    }

    await query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
    res.status(201).json({ message: 'Product added to cart' });
  }),
);

// PUT /api/cart/:productId { quantity } — set exact quantity
cartRouter.put(
  '/:productId',
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const productId = parseId(req.params.productId, 'productId');
    const quantity = parseIntField(req.body?.quantity, 'quantity');
    if (quantity <= 0) throw new HttpError(400, 'Quantity must be positive');

    const product = await getProduct(productId);
    if (quantity > Number(product.stock)) {
      throw new HttpError(409, `Not enough stock: ${product.stock} available`);
    }

    const result = await query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity
       RETURNING id`,
      [userId, productId, quantity],
    );
    res.json({ message: 'Cart updated', cartItemId: Number(result.rows[0].id) });
  }),
);

// DELETE /api/cart/:productId — remove one product from cart
cartRouter.delete(
  '/:productId',
  asyncHandler(async (req, res) => {
    const productId = parseId(req.params.productId, 'productId');
    const result = await query(
      'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [req.user!.id, productId],
    );
    if (!result.rowCount) throw new HttpError(404, 'Cart item not found');
    res.status(204).end();
  }),
);

// DELETE /api/cart — clear the whole cart
cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    res.status(204).end();
  }),
);