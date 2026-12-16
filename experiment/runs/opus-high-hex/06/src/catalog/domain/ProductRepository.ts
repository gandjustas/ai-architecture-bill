import type { Page } from '../../shared/domain/Page';
import type { Product } from './Product';

/** Порт хранилища товаров. Реализация — в infrastructure. */
export interface ProductRepository {
  findById(id: string): Promise<Product | null>;
  findByIds(ids: readonly string[]): Promise<Product[]>;
  /**
   * Загружает товары с блокировкой от конкурентных изменений до конца
   * текущей транзакции (порядок блокировки детерминирован, чтобы избежать взаимоблокировок).
   */
  lockByIds(ids: readonly string[]): Promise<Product[]>;
  list(page: Page): Promise<Product[]>;
  add(product: Product): Promise<void>;
  update(product: Product): Promise<void>;
}
