import { Product } from '../domain/product';

/**
 * bounded context: catalog — порты.
 * Реализация репозитория — в infrastructure (PostgreSQL).
 */

export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  findAll(): Promise<Product[]>;
  save(product: Product): Promise<void>;
}
