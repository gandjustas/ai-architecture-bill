import { Product } from '../../domain/Product';

export interface ProductRepository {
  insert(product: Product): Promise<void>;
  update(product: Product): Promise<void>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: string[]): Promise<Product[]>;
  /** Читает товары с блокировкой на время транзакции (для безопасного списания). */
  findByIdsForUpdate(ids: string[]): Promise<Product[]>;
  list(): Promise<Product[]>;
}
