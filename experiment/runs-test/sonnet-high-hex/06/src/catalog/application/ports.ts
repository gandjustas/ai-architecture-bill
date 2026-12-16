import { Product } from '../domain/product';

/** Outbound port: persistence of products. Implemented in infrastructure. */
export interface ProductRepository {
  add(product: Product): Promise<void>;
  save(product: Product): Promise<void>;
  findById(id: string): Promise<Product | null>;
  findAll(): Promise<Product[]>;
  /**
   * Loads the given products and locks them until the surrounding transaction ends.
   * Implementations must lock in a stable order to avoid deadlocks.
   */
  findByIdsForUpdate(ids: string[]): Promise<Product[]>;
  findByIds(ids: string[]): Promise<Product[]>;
}
