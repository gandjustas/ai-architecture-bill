/**
 * Public API of the catalog bounded context. Other contexts may import only from
 * this file (and only through their own adapters).
 */

export interface ProductSnapshot {
  readonly id: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly stock: number;
}

export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

export interface CatalogApi {
  /** Returns the products that exist among `ids`. */
  findProducts(ids: string[]): Promise<ProductSnapshot[]>;
  /** Takes stock out; fails with `insufficient_stock` / `product_not_found`, all-or-nothing within the caller's transaction. */
  reserveStock(lines: StockLine[]): Promise<void>;
  /** Puts stock back. */
  releaseStock(lines: StockLine[]): Promise<void>;
}
