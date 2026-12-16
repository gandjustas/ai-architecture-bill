import { Product } from '../domain/product';

export interface FindOptions {
  /** Заблокировать записи до конца текущей транзакции. */
  forUpdate?: boolean;
}

/** Порт хранилища товаров. Реализация — catalog/infrastructure. */
export interface ProductRepository {
  findById(id: string, options?: FindOptions): Promise<Product | null>;
  /** Возвращает найденные товары, упорядоченные по id (для детерминированных блокировок). */
  findByIds(ids: readonly string[], options?: FindOptions): Promise<Product[]>;
  list(): Promise<Product[]>;
  save(product: Product): Promise<void>;
}
