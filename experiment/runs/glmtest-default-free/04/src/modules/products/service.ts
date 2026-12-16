import type { PoolClient } from 'pg';
import { query, withTransaction } from '../../db';
import { conflict, notFound } from '../../errors';
import type { Currency } from '../../types';

export interface Product {
  id: number;
  name: string;
  /** Price in minor currency units (kopecks/cents). */
  price: number;
  currency: Currency;
  stock: number;
  createdAt: string;
}

interface ProductRow {
  id: number;
  name: string;
  price: number;
  currency: Currency;
  stock: number;
  created_at: Date;
}

function mapProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    price: row.price,
    currency: row.currency,
    stock: row.stock,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listProducts(): Promise<Product[]> {
  const { rows } = await query<ProductRow>(
    'SELECT id, name, price, currency, stock, created_at FROM products ORDER BY id',
  );
  return rows.map(mapProduct);
}

export async function getProduct(id: number): Promise<Product> {
  const { rows } = await query<ProductRow>(
    'SELECT id, name, price, currency, stock, created_at FROM products WHERE id = $1',
    [id],
  );
  if (!rows[0]) {
    throw notFound('Product not found');
  }
  return mapProduct(rows[0]);
}

export async function createProduct(name: string, price: number, stock: number, currency: Currency): Promise<Product> {
  const { rows } = await query<ProductRow>(
    'INSERT INTO products (name, price, stock, currency) VALUES ($1, $2, $3, $4) RETURNING id, name, price, currency, stock, created_at',
    [name, price, stock, currency],
  );
  return mapProduct(rows[0]);
}

export interface ProductPatch {
  name?: string;
  price?: number;
  currency?: Currency;
  stock?: number;
}

export async function updateProduct(id: number, patch: ProductPatch): Promise<Product> {
  return withTransaction(async (client) => {
    // Lock the row so stock updates cannot race with checkout.
    const current = await client.query<ProductRow>(
      'SELECT id, name, price, currency, stock, created_at FROM products WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (current.rowCount === 0) {
      throw notFound('Product not found');
    }
    const { rows } = await client.query<ProductRow>(
      `UPDATE products
       SET name = COALESCE($2, name),
           price = COALESCE($3, price),
           currency = COALESCE($4, currency),
           stock = COALESCE($5, stock)
       WHERE id = $1
       RETURNING id, name, price, currency, stock, created_at`,
      [id, patch.name ?? null, patch.price ?? null, patch.currency ?? null, patch.stock ?? null],
    );
    return mapProduct(rows[0]);
  });
}

/**
 * Atomically decrements stock if enough units are available.
 * Returns false when the product does not exist or has insufficient stock.
 */
export async function tryReserveStock(client: PoolClient, productId: number, quantity: number): Promise<boolean> {
  const result = await client.query(
    'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1',
    [quantity, productId],
  );
  return (result.rowCount ?? 0) === 1;
}
