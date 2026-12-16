import type { Currency } from '../../shared/domain/Currency';

/**
 * Опубликованный интерфейс контекста catalog для других контекстов.
 * Другие контексты зависят только от этого файла, а не от домена каталога.
 * Суммы — в минимальных единицах валюты (копейки, центы).
 */
export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

export interface ProductInfo {
  readonly productId: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly currency: Currency;
  readonly stock: number;
}

export interface ReservedLine {
  readonly productId: string;
  readonly name: string;
  readonly unitPriceMinor: number;
  readonly currency: Currency;
  readonly quantity: number;
}

export interface CatalogApi {
  /** Отсутствующие товары в результат не попадают. */
  findProducts(productIds: readonly string[]): Promise<ProductInfo[]>;
  /**
   * Атомарно списывает остатки по всем строкам и возвращает цены (с валютой) на момент списания.
   * Если хотя бы одной позиции не хватает — ничего не списывается (ошибка INSUFFICIENT_STOCK).
   * Участвует в транзакции вызывающего.
   */
  reserveStock(lines: readonly StockLine[]): Promise<ReservedLine[]>;
  /** Возвращает остатки на склад. Участвует в транзакции вызывающего. */
  releaseStock(lines: readonly StockLine[]): Promise<void>;
}
