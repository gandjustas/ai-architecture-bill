import { PgDatabase } from '../../infrastructure/db/pg-database';
import { Currency } from '../../shared/kernel/money';
import { ProductRepository } from '../application/ports';
import { Product } from '../domain/product';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

const toProduct = (row: ProductRow) =>
  Product.restore({
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: row.price_kopecks,
    currency: row.currency,
    stock: row.stock,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validIds = (ids: string[]) => [...new Set(ids)].filter((id) => UUID.test(id)).sort();

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: PgDatabase) {}

  async add(product: Product): Promise<void> {
    await this.db.query(
      `INSERT INTO products (id, name, description, price_kopecks, currency, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        product.id,
        product.name,
        product.description,
        product.priceKopecks,
        product.currency,
        product.stock,
        product.createdAt,
        product.updatedAt,
      ],
    );
  }

  async save(product: Product): Promise<void> {
    await this.db.query(
      `UPDATE products
          SET name = $2, description = $3, price_kopecks = $4, currency = $5, stock = $6, updated_at = $7
        WHERE id = $1`,
      [
        product.id,
        product.name,
        product.description,
        product.priceKopecks,
        product.currency,
        product.stock,
        product.updatedAt,
      ],
    );
  }

  async findById(id: string): Promise<Product | null> {
    const [product] = await this.findByIds([id]);
    return product ?? null;
  }

  async findAll(): Promise<Product[]> {
    const { rows } = await this.db.query<ProductRow>(
      'SELECT * FROM products ORDER BY created_at, id',
    );
    return rows.map(toProduct);
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    const valid = validIds(ids);
    if (valid.length === 0) {
      return [];
    }
    const { rows } = await this.db.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id',
      [valid],
    );
    return rows.map(toProduct);
  }

  async findByIdsForUpdate(ids: string[]): Promise<Product[]> {
    const valid = validIds(ids);
    if (valid.length === 0) {
      return [];
    }
    // ORDER BY id => every transaction locks rows in the same order (no deadlocks)
    const { rows } = await this.db.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [valid],
    );
    return rows.map(toProduct);
  }
}
