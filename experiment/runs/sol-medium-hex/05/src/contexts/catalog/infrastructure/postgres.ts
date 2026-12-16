import type { Database } from '../../../infrastructure/postgres.js';
import type { Currency } from '../../../shared/money.js';
import type { ProductRepository, StockRepository } from '../application/ports.js';
import type { Product } from '../domain/product.js';

interface ProductRow {
  id: string;
  name: string;
  price_minor: string;
  currency: Currency;
  stock: number;
}

function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    priceMinor: Number(row.price_minor),
    currency: row.currency,
    stock: row.stock,
  };
}

const PRODUCT_COLUMNS = 'id, name, price_minor, currency, stock';

export class PostgresProducts implements ProductRepository, StockRepository {
  constructor(private readonly database: Database) {}

  async list(): Promise<Product[]> {
    const result = await this.database.query<ProductRow>(
      `SELECT ${PRODUCT_COLUMNS} FROM products ORDER BY name, id`,
    );
    return result.rows.map(toProduct);
  }

  async find(id: string): Promise<Product | undefined> {
    const result = await this.database.query<ProductRow>(
      `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1`,
      [id],
    );
    return result.rows[0] && toProduct(result.rows[0]);
  }

  async create(product: Product): Promise<void> {
    await this.database.query(
      `INSERT INTO products (${PRODUCT_COLUMNS}) VALUES ($1, $2, $3, $4, $5)`,
      [product.id, product.name, product.priceMinor, product.currency, product.stock],
    );
  }

  async lockProducts(ids: readonly string[]): Promise<Product[]> {
    const result = await this.database.query<ProductRow>(
      `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
      [ids],
    );
    return result.rows.map(toProduct);
  }

  async setStock(id: string, stock: number): Promise<void> {
    await this.database.query('UPDATE products SET stock = $2 WHERE id = $1', [id, stock]);
  }
}
