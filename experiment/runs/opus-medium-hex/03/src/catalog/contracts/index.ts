/**
 * Публичный контракт контекста catalog.
 * Другие контексты (orders) зависят только от этих типов, а не от домена каталога.
 */
import { MoneyDto } from '../../shared/domain/money';

export interface ProductSnapshot {
  productId: string;
  name: string;
  /** Цена с валютой товара. */
  price: MoneyDto;
  stock: number;
}

export interface StockItem {
  productId: string;
  quantity: number;
}

export interface ReservedItem {
  productId: string;
  name: string;
  /** Цена на момент списания (с валютой) — фиксируется в заказе. */
  unitPrice: MoneyDto;
  quantity: number;
}

export interface CatalogApi {
  /** Возвращает только существующие товары. */
  getProducts(productIds: readonly string[]): Promise<ProductSnapshot[]>;

  /**
   * Атомарно списывает остатки по всем позициям.
   * Бросает NotFoundError (PRODUCT_NOT_FOUND) или ConflictError (INSUFFICIENT_STOCK);
   * в этом случае ничего не списывается. Присоединяется к транзакции вызывающего.
   */
  reserveStock(items: readonly StockItem[]): Promise<ReservedItem[]>;

  /** Возвращает остатки на склад. Присоединяется к транзакции вызывающего. */
  releaseStock(items: readonly StockItem[]): Promise<void>;
}
