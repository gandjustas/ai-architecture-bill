/**
 * Публичный контракт контекста catalog для других контекстов.
 * Другие контексты могут импортировать из catalog ТОЛЬКО этот файл
 * (проверяется скриптом check:arch). Внутреннее устройство каталога скрыто.
 */

export interface ProductSnapshot {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  /** Сколько единиц доступно на складе сейчас. */
  available: number;
}

export interface StockItem {
  productId: string;
  quantity: number;
}

export interface ReservedItem {
  productId: string;
  name: string;
  /** Цена за единицу на момент резервирования. */
  unitPriceKopecks: number;
  quantity: number;
}

export interface CatalogApi {
  /** Возвращает только существующие товары. */
  findProducts(productIds: string[]): Promise<ProductSnapshot[]>;
  /**
   * Атомарно списывает остатки по всем позициям (всё или ничего) и возвращает цены на момент списания.
   * Вызывать внутри транзакции: строки товаров блокируются до её конца.
   */
  reserveStock(items: StockItem[]): Promise<ReservedItem[]>;
  /** Возвращает остатки на склад. Вызывать внутри транзакции. */
  releaseStock(items: StockItem[]): Promise<void>;
}
