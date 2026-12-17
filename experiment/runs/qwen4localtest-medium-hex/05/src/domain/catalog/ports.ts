import { Product } from './product';

/** Outbound port of the "catalog" context. Implemented in infrastructure. */
export interface ProductRepository {
  save(product: Product): Promise<void>;
  findById(id: string): Promise<Product | null>;
  findAll(): Promise<Product[]>;
}