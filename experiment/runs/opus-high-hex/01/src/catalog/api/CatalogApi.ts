/**
 * Опубликованный интерфейс контекста catalog для других контекстов.
 * Другие контексты зависят только от этого файла, а не от домена каталога.
 */
export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

export interface ProductInfo {
  readonly productId: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly stock: number;
}

export interface ReservedLine {
  readonly productId: string;
  readonly name: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

export interface CatalogApi {
  /** Отсутствующие товары в результат не попадают. */
  findProducts(productIds: readonly string[]): Promise<ProductInfo[]>;
  /**
   * Атомарно списывает остатки по всем строкам и возвращает цены на момент списания.
   * Если хотя бы одной позиции не хватает — ничего не списывается (ошибка INSUFFICIENT_STOCK).
   * Участвует в транзакции вызывающего.
   */
  reserveStock(lines: readonly StockLine[]): Promise<ReservedLine[]>;
  /** Возвращает остатки на склад. Участвует в транзакции вызывающего. */
  releaseStock(lines: readonly StockLine[]): Promise<void>;
}
