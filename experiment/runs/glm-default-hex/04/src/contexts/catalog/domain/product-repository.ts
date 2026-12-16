import { Product } from './product';

export interface ProductReservation {
  productId: string;
  quantity: number;
}

/** Port: persistence of products, including atomic stock operations. */
export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  findByIds(ids: readonly string[]): Promise<Product[]>;
  list(params: { limit: number; offset: number }): Promise<Product[]>;
  save(product: Product): Promise<void>;
  /**
   * Atomically decrements stock for ALL items or for none (single transaction).
   * Returns false if at least one product lacks the requested quantity.
   */
  reserveStock(items: readonly ProductReservation[]): Promise<boolean>;
  /** Unconditionally returns stock (used on order cancellation / compensation). */
  releaseStock(items: readonly ProductReservation[]): Promise<void>;
}
