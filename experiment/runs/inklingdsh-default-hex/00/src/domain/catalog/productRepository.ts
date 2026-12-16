import { Product } from './product';

/** Repository port for the catalog context. Implemented in infrastructure. */
export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  findAll(): Promise<Product[]>;
  save(product: Product): Promise<Product>;
  /**
   * Atomically decrements stock by `delta`, or throws InsufficientStockError.
   * Must be implemented as an atomic SQL operation (UPDATE ... WHERE stock >= delta).
   */
  decrementStock(id: string, delta: number): Promise<Product>;
  /** Atomically increases stock by `delta`. */
  incrementStock(id: string, delta: number): Promise<Product>;
}
