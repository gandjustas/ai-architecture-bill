import { Currency, MinorUnits } from '../../../shared/domain/money';

/**
 * Published interface of the catalog context. Other contexts depend only on
 * this contract, never on catalog internals. Prices are minor units in the
 * product's own currency.
 */

export type CatalogProductSnapshot = {
  productId: string;
  title: string;
  priceMinor: MinorUnits;
  currency: Currency;
  availableStock: number;
};

export type CatalogReservation = {
  productId: string;
  quantity: number;
};

export interface CatalogApi {
  getSnapshots(productIds: readonly string[]): Promise<Map<string, CatalogProductSnapshot>>;
  /** Throws InsufficientStockError if any product lacks stock; all-or-nothing. */
  reserveStock(items: readonly CatalogReservation[]): Promise<void>;
  releaseStock(items: readonly CatalogReservation[]): Promise<void>;
}
