import { Pool } from 'pg';
import { ProductRepository, StockItem } from '../application/ports';
import { Product } from '../domain/Product';

const map = (r: any): Product => ({ id: r.id, name: r.name, priceCents: r.price_cents, currency: r.currency, stock: r.stock, createdAt: r.created_at });

export const catalogSchema = `
CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  stock INTEGER NOT NULL CHECK (stock >= 0),
  created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'`;

export class PgProductRepository implements ProductRepository {
  constructor(private pool: Pool) {}

  async create(p: Product) {
    await this.pool.query('INSERT INTO products (id,name,price_cents,stock,created_at,currency) VALUES ($1,$2,$3,$4,$5,$6)',
      [p.id, p.name, p.priceCents, p.stock, p.createdAt, p.currency]);
  }
  async update(id: string, patch: { name?: string; priceCents?: number; currency?: string; stock?: number }) {
    const r = await this.pool.query(
      `UPDATE products SET name=COALESCE($2,name), price_cents=COALESCE($3,price_cents), stock=COALESCE($4,stock), currency=COALESCE($5,currency)
       WHERE id=$1 RETURNING *`, [id, patch.name ?? null, patch.priceCents ?? null, patch.stock ?? null, patch.currency ?? null]);
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  async findById(id: string) {
    const r = await this.pool.query('SELECT * FROM products WHERE id=$1', [id]);
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  async findByIds(ids: string[]) {
    if (!ids.length) return [];
    const r = await this.pool.query('SELECT * FROM products WHERE id = ANY($1::uuid[])', [ids]);
    return r.rows.map(map);
  }
  async list() {
    const r = await this.pool.query('SELECT * FROM products ORDER BY created_at, id');
    return r.rows.map(map);
  }

  async reserve(items: StockItem[]): Promise<string[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const failed: string[] = [];
      // deterministic order avoids deadlocks between concurrent checkouts
      for (const it of [...items].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const r = await client.query('UPDATE products SET stock = stock - $2 WHERE id=$1 AND stock >= $2', [it.productId, it.quantity]);
        if (r.rowCount !== 1) failed.push(it.productId);
      }
      await client.query(failed.length ? 'ROLLBACK' : 'COMMIT');
      return failed;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async release(items: StockItem[]) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const it of [...items].sort((a, b) => a.productId.localeCompare(b.productId))) {
        await client.query('UPDATE products SET stock = stock + $2 WHERE id=$1', [it.productId, it.quantity]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
