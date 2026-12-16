import { Product, StockItem } from '../../domain/product';

export interface ProductRepository {
  list(): Promise<Product[]>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: string[]): Promise<Product[]>;
  add(product: Product): Promise<void>;
  addStock(productId: string, quantity: number): Promise<boolean>;
  /** Atomically decreases stock for all items; throws InsufficientStockError if any item lacks stock. */
  reserveStock(items: StockItem[]): Promise<void>;
  releaseStock(items: StockItem[]): Promise<void>;
}
