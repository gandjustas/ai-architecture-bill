import { pool } from '../../db/pool';
import { HttpError } from '../../lib/errors';

export interface ProductRecord {
  id: number;
  name: string;
  description: string | null;
  price_kopecks: string; // BIGINT pg возвращает строкой
  stock: number;
  created_at: Date;
}

export interface ProductDto {
  id: number;
  name: string;
  description: string | null;
  priceKopecks: number;
  stock: number;
  createdAt: Date;
}

export interface ProductPatch {
  name?: string;
  description?: string | null;
  priceKopecks?: number;
  stock?: number;
}

function toDto(row: ProductRecord): ProductDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: Number(row.price_kopecks),
    stock: row.stock,
    createdAt: row.created_at,
  };
}

export async function listProducts(opts: {
  search?: string;
  limit: number;
  offset: number;
}): Promise<{ items: ProductDto[]; total: number }> {
  const where = opts.search ? 'WHERE name ILIKE $1' : '';
  const searchParams = opts.search ? [opts.search] : [];
  const rowsParams = [...searchParams, opts.limit, opts.offset];

  const { rows } = await pool.query<ProductRecord>(
    `SELECT * FROM products ${where} ORDER BY id
     LIMIT $${rowsParams.length - 1} OFFSET $${rowsParams.length}`,
    rowsParams,
  );
  const { rows: countRows } = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM products ${where}`,
    searchParams,
  );
  return { items: rows.map(toDto), total: Number(countRows[0].total) };
}

export async function getProduct(id: number): Promise<ProductDto> {
  const { rows } = await pool.query<ProductRecord>('SELECT * FROM products WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'Товар не найден');
  return toDto(rows[0]);
}

export async function createProduct(input: {
  name: string;
  description: string | null;
  priceKopecks: number;
  stock: number;
}): Promise<ProductDto> {
  const { rows } = await pool.query<ProductRecord>(
    `INSERT INTO products (name, description, price_kopecks, stock)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [input.name, input.description, input.priceKopecks, input.stock],
  );
  return toDto(rows[0]);
}

export async function updateProduct(id: number, patch: ProductPatch): Promise<ProductDto> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.name !== undefined) {
    fields.push('name');
    values.push(patch.name);
  }
  if (patch.description !== undefined) {
    fields.push('description');
    values.push(patch.description);
  }
  if (patch.priceKopecks !== undefined) {
    fields.push('price_kopecks');
    values.push(patch.priceKopecks);
  }
  if (patch.stock !== undefined) {
    fields.push('stock');
    values.push(patch.stock);
  }
  if (fields.length === 0) throw new HttpError(400, 'Не передано ни одного поля для обновления');

  values.push(id);
  const { rows } = await pool.query<ProductRecord>(
    `UPDATE products SET ${fields.map((f, i) => `${f} = $${i + 1}`).join(', ')}
     WHERE id = $${values.length} RETURNING *`,
    values,
  );
  if (!rows[0]) throw new HttpError(404, 'Товар не найден');
  return toDto(rows[0]);
}
