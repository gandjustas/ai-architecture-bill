import { Product } from '../domain/Product';

export interface StockItem { productId: string; quantity: number }

export interface ProductRepository {
  create(p: Product): Promise<void>;
  update(id: string, patch: { name?: string; priceCents?: number; currency?: string; stock?: number }): Promise<Product | null>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: string[]): Promise<Product[]>;
  list(): Promise<Product[]>;
  /**
   * Atomically decrements stock for all items (all or nothing).
   * Returns ids of products that lack stock / do not exist; empty array = success.
   */
  reserve(items: StockItem[]): Promise<string[]>;
  /** Atomically increments stock for all items. */
  release(items: StockItem[]): Promise<void>;
}
