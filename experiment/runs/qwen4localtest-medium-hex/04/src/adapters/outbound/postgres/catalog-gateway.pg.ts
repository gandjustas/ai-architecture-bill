import { Pool } from 'pg';
import { CatalogGateway, CatalogProductInfo } from '../../../domain/orders/ports';
import { OutOfStockError } from '../../../domain/shared/errors';
import { Currency } from '../../../domain/shared/currency';

interface ProductRow {
  id: string;
  name: string;
  price_cents: number;
  currency: Currency;
  stock: number;
}

/**
 * Infrastructure implementation of the orders -> catalog port.
 * reserve() is a single atomic conditional UPDATE: it only succeeds when
 * there is enough stock, which makes it safe under concurrency.
 */
export class PgCatalogGateway implements CatalogGateway {
  constructor(private readonly pool: Pool) {}

  async getProduct(productId: string): Promise<CatalogProductInfo | null> {
    const result = await this.pool.query<ProductRow>(
      'SELECT id, name, price_cents, currency, stock FROM products WHERE id = $1',
      [productId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      priceCents: row.price_cents,
      currency: row.currency,
      stock: row.stock,
    };
  }

  async reserve(productId: string, quantity: number): Promise<void> {
    const result = await this.pool.query(
      'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1',
      [quantity, productId],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new OutOfStockError(productId);
    }
  }

  async release(productId: string, quantity: number): Promise<void> {
    await this.pool.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [
      quantity,
      productId,
    ]);
  }
}