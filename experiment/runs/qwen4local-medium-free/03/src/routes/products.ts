import { Router } from 'express';
import { query } from '../db';
import { HttpError, parseId, parseIntField } from '../utils/http';
import { asyncHandler } from '../utils/asyncHandler';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { isCurrency } from '../currency';

export const productsRouter = Router();

interface ProductRow {
  id: number;
  title: string;
  description: string | null;
  price_cents: string | number;
  currency: string;
  stock: number;
  created_at: Date;
}

const PRODUCT_COLUMNS =
  'id, title, description, price_cents, currency, stock, created_at';

export function serializeProduct(row: ProductRow) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    priceCents: Number(row.price_cents),
    currency: row.currency,
    stock: Number(row.stock),
    createdAt: row.created_at,
  };
}

// GET /api/products — public catalog
productsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const result = await query(
      `SELECT ${PRODUCT_COLUMNS} FROM products ORDER BY id`,
    );
    res.json({ products: result.rows.map(serializeProduct) });
  }),
);

// GET /api/products/:id
productsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const result = await query(
      `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1`,
      [id],
    );
    if (!result.rows[0]) throw new HttpError(404, 'Product not found');
    res.json({ product: serializeProduct(result.rows[0]) });
  }),
);

interface ProductInput {
  title?: unknown;
  description?: unknown;
  priceCents?: unknown;
  stock?: unknown;
}

function validateProductInput(body: ProductInput, partial: boolean) {
  const patch: Record<string, unknown> = {};

  if (!partial || body.title !== undefined) {
    const title = String(body.title ?? '').trim();
    if (!title) throw new HttpError(400, 'Field "title" is required');
    patch.title = title;
  }
  if (body.description !== undefined) {
    patch.description =
      body.description === null ? null : String(body.description).trim();
  }
  if (!partial || body.priceCents !== undefined) {
    const price = parseIntField(body.priceCents, 'priceCents');
    if (price < 0) throw new HttpError(400, 'Field "priceCents" must be >= 0');
    patch.priceCents = price;
  }
  if (!partial || body.currency !== undefined) {
    const currency = body.currency === undefined ? 'RUB' : body.currency;
    if (!isCurrency(currency)) {
      throw new HttpError(400, 'Field "currency" must be one of: RUB, USD, EUR');
    }
    patch.currency = String(currency).toUpperCase();
  }
  if (!partial || body.stock !== undefined) {
    const stock = parseIntField(body.stock, 'stock');
    if (stock < 0) throw new HttpError(400, 'Field "stock" must be >= 0');
    patch.stock = stock;
  }
  return patch;
}

// POST /api/products — admin creates a product
productsRouter.post(
  '/',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const patch = validateProductInput(req.body ?? {}, false);
    const result = await query(
      `INSERT INTO products (title, description, price_cents, currency, stock)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PRODUCT_COLUMNS}`,
      [
        patch.title,
        patch.description ?? null,
        patch.priceCents,
        patch.currency,
        patch.stock,
      ],
    );
    res.status(201).json({ product: serializeProduct(result.rows[0]) });
  }),
);

// PATCH /api/products/:id — admin updates a product
productsRouter.patch(
  '/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    const patch = validateProductInput(req.body ?? {}, true);

    const columns: Record<string, string> = {
      title: 'title',
      description: 'description',
      priceCents: 'price_cents',
      currency: 'currency',
      stock: 'stock',
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, column] of Object.entries(columns)) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        sets.push(`${column} = $${params.length}`);
      }
    }
    if (!sets.length) throw new HttpError(400, 'Nothing to update');
    params.push(id);

    const result = await query(
      `UPDATE products SET ${sets.join(', ')}
       WHERE id = $${params.length}
       RETURNING ${PRODUCT_COLUMNS}`,
      params,
    );
    if (!result.rows[0]) throw new HttpError(404, 'Product not found');
    res.json({ product: serializeProduct(result.rows[0]) });
  }),
);

// DELETE /api/products/:id — admin removes a product
productsRouter.delete(
  '/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    try {
      const result = await query('DELETE FROM products WHERE id = $1', [id]);
      if (!result.rowCount) throw new HttpError(404, 'Product not found');
    } catch (err) {
      // Foreign key violation: product is referenced by cart items or orders.
      if ((err as { code?: string }).code === '23503') {
        throw new HttpError(
          409,
          'Product cannot be deleted: it is referenced by carts or orders',
        );
      }
      throw err;
    }
    res.status(204).end();
  }),
);