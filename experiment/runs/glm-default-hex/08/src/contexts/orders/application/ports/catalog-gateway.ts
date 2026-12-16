import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Port: how the orders context sees the catalog (anti-corruption layer).
 * The implementation is bound in the composition root and delegates to the
 * catalog context's published interface (CatalogApi).
 */

export type CatalogItemSnapshot = {
  productId: string;
  title: string;
  priceMinor: MinorUnits;
  currency: Currency;
  availableStock: number;
};

export type StockReservation = {
  productId: string;
  quantity: number;
};

export interface CatalogGateway {
  getSnapshots(productIds: readonly string[]): Promise<Map<string, CatalogItemSnapshot>>;
  /** All-or-nothing stock decrement; throws InsufficientStockError on shortage. */
  reserveStock(items: readonly StockReservation[]): Promise<void>;
  /** Returns previously reserved stock (cancellation, compensation). */
  releaseStock(items: readonly StockReservation[]): Promise<void>;
}
