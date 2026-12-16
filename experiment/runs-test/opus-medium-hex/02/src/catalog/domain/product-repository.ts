import { Product } from './product';

export interface ProductRepository {
  list(): Promise<Product[]>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: string[]): Promise<Product[]>;
  /** Loads products and locks them until the surrounding transaction ends. */
  findByIdsForUpdate(ids: string[]): Promise<Product[]>;
  save(product: Product): Promise<void>;
}
