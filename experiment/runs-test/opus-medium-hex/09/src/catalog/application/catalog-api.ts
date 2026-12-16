/**
 * Published interface of the catalog context. Other bounded contexts may only
 * depend on this contract (through their own ports and adapters).
 */
export interface ProductInfo {
  productId: string;
  name: string;
  priceKopecks: number;
  currency: string;
  stock: number;
}

export interface StockLine {
  productId: string;
  quantity: number;
}

export interface ReservedLine {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: string;
  quantity: number;
}

export interface CatalogApi {
  getProducts(productIds: string[]): Promise<ProductInfo[]>;
  /** Atomically decrements stock for all lines and returns current price snapshots. */
  reserveStock(lines: StockLine[]): Promise<ReservedLine[]>;
  /** Returns stock to the warehouse. */
  releaseStock(lines: StockLine[]): Promise<void>;
}
