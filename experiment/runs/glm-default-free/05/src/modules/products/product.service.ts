import { pool } from '../../db/pool';
import { Currency, parseCurrency } from '../../lib/currency';
import { HttpError } from '../../lib/errors';

export interface ProductRecord {
  id: number;
  name: string;
  description: string | null;
  currency: Currency;
  price_minor: string; // BIGINT pg возвращает строкой
  stock: number;
  created_at: Date;
}

export interface ProductDto {
  id: number;
  name: string;
  description: string | null;
  currency: Currency;
  /** Цена в минорных единицах валюты (копейки для RUB, центы для USD/EUR). */
  priceMinor: number;
  stock: number;
  createdAt: Date;
}

export interface ProductPatch {
  name?: string;
  description?: string | null;
  currency?: Currency;
  priceMinor?: number;
  stock?: number;
}

function toDto(row: ProductRecord): ProductDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    currency: row.currency,
    priceMinor: Number(row.price_minor),
    stock: row.stock,
    createdAt: row.created_at,
  };
}

export async function listProducts(opts: {
  search?: string;
  currency?: Currency;
  limit: number;
  offset: number;
}): Promise<{ items: ProductDto[]; total: number }> {
  const conditions: string[] = [];
  const searchParams: unknown[] = [];
  if (opts.search) {
    searchParams.push(`%${opts.search}%`);
    conditions.push(`name ILIKE $${searchParams.length}`);
  }
  if (opts.currency) {
    searchParams.push(opts.currency);
    conditions.push(`currency = $${searchParams.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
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
  currency: Currency;
  priceMinor: number;
  stock: number;
}): Promise<ProductDto> {
  const { rows } = await pool.query<ProductRecord>(
    `INSERT INTO products (name, description, currency, price_minor, stock)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [input.name, input.description, input.currency, input.priceMinor, input.stock],
  );
  return toDto(rows[0]);
}

export async function updateProduct(id: number, patch: ProductPatch): Promise<ProductDto> {
  const { rows: currentRows } = await pool.query<ProductRecord>(
    'SELECT * FROM products WHERE id = $1',
    [id],
  );
  const current = currentRows[0];
  if (!current) throw new HttpError(404, 'Товар не найден');

  // Смена валюты товара, лежащего в корзинах, молча сделала бы корзины
  // «смешанными» — запрещаем её, пока товар где-то в корзине.
  if (patch.currency !== undefined && patch.currency !== current.currency) {
    const { rows: inCartRows } = await pool.query(
      'SELECT 1 FROM cart_items WHERE product_id = $1 LIMIT 1',
      [id],
    );
    if (inCartRows.length > 0) {
      throw new HttpError(
        409,
        `Нельзя менять валюту товара, пока он есть в корзинах покупателей (валюта товара: ${current.currency})`,
      );
    }
  }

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
  if (patch.currency !== undefined) {
    fields.push('currency');
    values.push(patch.currency);
  }
  if (patch.priceMinor !== undefined) {
    fields.push('price_minor');
    values.push(patch.priceMinor);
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
  return toDto(rows[0]);
}
