/**
 * What the orders context needs from the product catalog. Implemented in
 * infrastructure by an adapter over the catalog's published API.
 */
export interface CatalogProduct {
  productId: string;
  name: string;
  priceKopecks: number;
  stock: number;
}

export interface ReservedItem {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  quantity: number;
}

export interface ProductCatalogPort {
  findProducts(productIds: string[]): Promise<CatalogProduct[]>;
  reserve(items: { productId: string; quantity: number }[]): Promise<ReservedItem[]>;
  release(items: { productId: string; quantity: number }[]): Promise<void>;
}
