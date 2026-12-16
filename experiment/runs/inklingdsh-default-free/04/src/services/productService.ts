import { query } from '../db';
import { badRequest, notFound } from '../errors';
import { Currency, Product } from '../types';
import { normalizeCurrency } from '../utils/currency';

function normalizeProduct(row: any): Product {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price_kopecks: Number(row.price_kopecks),
    currency: row.currency,
    stock: Number(row.stock),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listProducts(search?: string, currency?: string): Promise<Product[]> {
  const params: unknown[] = [];
  const conditions: string[] = [];
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    conditions.push(`(name ILIKE $${params.length} OR description ILIKE $${params.length})`);
  }
  if (currency) {
    params.push(normalizeCurrency(currency));
    conditions.push(`currency = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT * FROM products ${where} ORDER BY name ASC`,
    params
  );
  return rows.map(normalizeProduct);
}

export async function getProduct(id: number): Promise<Product> {
  const { rows } = await query('SELECT * FROM products WHERE id = $1', [id]);
  if (rows.length === 0) throw notFound('Product not found');
  return normalizeProduct(rows[0]);
}

export async function createProduct(input: {
  name: string;
  description?: string | null;
  price_kopecks: number;
  currency?: Currency;
  stock?: number;
}): Promise<Product> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw badRequest('name is required');
  if (!Number.isSafeInteger(input.price_kopecks) || input.price_kopecks < 0) {
    throw badRequest('price_kopecks must be a non-negative integer (in minor units)');
  }
  const currency = normalizeCurrency(input.currency);
  const stock = input.stock ?? 0;
  if (!Number.isInteger(stock) || stock < 0) {
    throw badRequest('stock must be a non-negative integer');
  }

  const { rows } = await query(
    `INSERT INTO products (name, description, price_kopecks, currency, stock)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [name, input.description ?? null, input.price_kopecks, currency, stock]
  );
  return normalizeProduct(rows[0]);
}

export async function updateProduct(
  id: number,
  input: { name?: string; description?: string | null; price_kopecks?: number; currency?: Currency; stock?: number }
): Promise<Product> {
  const existing = await getProduct(id);

  const name = input.name !== undefined ? input.name.trim() : existing.name;
  if (!name) throw badRequest('name must not be empty');

  const price = input.price_kopecks !== undefined ? input.price_kopecks : existing.price_kopecks;
  if (!Number.isSafeInteger(price) || price < 0) {
    throw badRequest('price_kopecks must be a non-negative integer (in minor units)');
  }

  const currency = input.currency !== undefined ? normalizeCurrency(input.currency) : existing.currency;

  const stock = input.stock !== undefined ? input.stock : existing.stock;
  if (!Number.isInteger(stock) || stock < 0) {
    throw badRequest('stock must be a non-negative integer');
  }

  const description = input.description !== undefined ? input.description : existing.description;

  const { rows } = await query(
    `UPDATE products SET name = $1, description = $2, price_kopecks = $3, currency = $4, stock = $5, updated_at = now()
     WHERE id = $6
     RETURNING *`,
    [name, description, price, currency, stock, id]
  );
  return normalizeProduct(rows[0]);
}

export async function deleteProduct(id: number): Promise<void> {
  const { rowCount } = await query('DELETE FROM products WHERE id = $1', [id]);
  if (rowCount === 0) throw notFound('Product not found');
}
