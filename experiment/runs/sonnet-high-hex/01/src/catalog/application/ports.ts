import { Product } from '../domain/Product';

export interface ProductRepository {
  save(product: Product): Promise<void>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: string[]): Promise<Product[]>;
  /** Читает товары с блокировкой строк до конца текущей транзакции. */
  findByIdsForUpdate(ids: string[]): Promise<Product[]>;
  list(): Promise<Product[]>;
}
