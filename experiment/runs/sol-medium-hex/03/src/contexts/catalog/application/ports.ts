import type { Currency } from '../../../shared/money.js';
import type { Product } from '../domain/product.js';

export interface ProductRepository {
  list(): Promise<Product[]>;
  find(id: string): Promise<Product | undefined>;
  create(product: Product): Promise<void>;
}

export interface StockRepository {
  lockProducts(ids: readonly string[]): Promise<Product[]>;
  setStock(id: string, stock: number): Promise<void>;
}

export interface StockItem {
  productId: string;
  quantity: number;
}

export interface ReservedItem extends StockItem {
  name: string;
  unitPriceMinor: number;
  currency: Currency;
}

export interface CatalogInventory {
  reserve(items: readonly StockItem[]): Promise<ReservedItem[]>;
  release(items: readonly StockItem[]): Promise<void>;
}
