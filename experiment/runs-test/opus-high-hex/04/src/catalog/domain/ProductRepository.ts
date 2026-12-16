import type { Product } from './Product';

export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  findByIds(ids: readonly string[]): Promise<Product[]>;
  /**
   * Загружает товары с блокировкой на изменение (в рамках текущей транзакции).
   * Блокировки берутся в порядке id, чтобы параллельные заказы не взаимоблокировались.
   */
  findByIdsForUpdate(ids: readonly string[]): Promise<Product[]>;
  list(): Promise<Product[]>;
  save(product: Product): Promise<void>;
}
