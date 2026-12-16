import { Product } from '../domain/product';

export interface StockItem {
  productId: string;
  quantity: number;
}

export interface ProductRepository {
  list(): Promise<Product[]>;
  findByIds(ids: string[]): Promise<Product[]>;
  create(product: Product): Promise<void>;
  /** Atomically decreases stock; throws ConflictError if any item has insufficient stock. */
  reserveStock(items: StockItem[]): Promise<void>;
  releaseStock(items: StockItem[]): Promise<void>;
}
