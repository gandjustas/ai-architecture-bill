import type { Product } from './domain';

export interface CatalogRepository {
  insert(product: Product): Promise<void>;
  list(): Promise<Product[]>;
  find(id: string): Promise<Product | null>;
  findMany(ids: string[]): Promise<Product[]>;
  takeStock(id: string, quantity: number): Promise<Product | null>;
  returnStock(id: string, quantity: number): Promise<void>;
}
