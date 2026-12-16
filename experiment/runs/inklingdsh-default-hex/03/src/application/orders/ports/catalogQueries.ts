import { Currency } from '../../../domain/shared/currency';

/**
 * Port declared by the orders context; implemented by the catalog context.
 * Minimal read-only view needed to build cart lines and order items.
 */
export interface CatalogProductView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
}

export interface CatalogQueries {
  getProduct(productId: string): Promise<CatalogProductView | null>;
}
