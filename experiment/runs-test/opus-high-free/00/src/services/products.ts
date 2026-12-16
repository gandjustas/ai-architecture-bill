import type { Pool } from 'pg';

export interface Product {
  id: number;
  name: string;
  description: string;
  priceKopecks: number;
  stock: number;
  createdAt: string;
  updatedAt: string;
}

interface ProductRow {
  id: number;
  name: string;
  description: string;
  price_kopecks: number;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

const toProduct = (r: ProductRow): Product => ({
  id: r.id,
  name: r.name,
  description: r.description,
  priceKopecks: r.price_kopecks,
  stock: r.stock,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export interface ProductInput {
  name: string;
  description?: string;
  priceKopecks: number;
  stock: number;
}

export async function listProducts(pool: Pool, opts: { limit: number; offset: number; inStock?: boolean }): Promise<Product[]> {
  const { rows } = await pool.query<ProductRow>(
    `SELECT * FROM products
     WHERE ($3::boolean IS NOT TRUE OR stock > 0)
     ORDER BY id LIMIT $1 OFFSET $2`,
    [opts.limit, opts.offset, opts.inStock ?? false],
  );
  return rows.map(toProduct);
}

export async function getProduct(pool: Pool, id: number): Promise<Product | null> {
  const { rows } = await pool.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
  return rows[0] ? toProduct(rows[0]) : null;
}

export async function createProduct(pool: Pool, input: ProductInput): Promise<Product> {
  const { rows } = await pool.query<ProductRow>(
    `INSERT INTO products (name, description, price_kopecks, stock)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [input.name, input.description ?? '', input.priceKopecks, input.stock],
  );
  return toProduct(rows[0]);
}

export async function updateProduct(pool: Pool, id: number, patch: Partial<ProductInput>): Promise<Product | null> {
  const { rows } = await pool.query<ProductRow>(
    `UPDATE products SET
       name          = COALESCE($2, name),
       description   = COALESCE($3, description),
       price_kopecks = COALESCE($4, price_kopecks),
       stock         = COALESCE($5, stock),
       updated_at    = now()
     WHERE id = $1 RETURNING *`,
    [id, patch.name ?? null, patch.description ?? null, patch.priceKopecks ?? null, patch.stock ?? null],
  );
  return rows[0] ? toProduct(rows[0]) : null;
}
