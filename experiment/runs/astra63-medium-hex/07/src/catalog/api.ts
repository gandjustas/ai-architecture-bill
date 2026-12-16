import type { Actor } from '../users/api';
import type { Currency } from '../shared';

export type Product = { id: string; name: string; price: number; currency: Currency; stock: number };
export type NewProduct = Omit<Product, 'id'>;
export interface Catalog {
  list(): Promise<Product[]>;
  create(actor: Actor, input: NewProduct): Promise<Product>;
}
export interface Inventory {
  check(id: string, quantity: number): Promise<void>;
  reserve(id: string, quantity: number): Promise<Product>;
  restore(id: string, quantity: number): Promise<void>;
}
