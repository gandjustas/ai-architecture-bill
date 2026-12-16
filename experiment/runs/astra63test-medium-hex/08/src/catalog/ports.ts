import type { Currency } from "../money.js";
export type Product = {
  currency: Currency;
  id: number;
  name: string;
  priceKopecks: number;
  stock: number;
};
export interface ProductsRepository {
  create(product: Omit<Product, "id">): Promise<Product>;
  list(): Promise<Product[]>;
  get(id: number, lock: boolean): Promise<Product | undefined>;
  setStock(id: number, stock: number): Promise<void>;
}
export interface Inventory {
  lookup(id: number): Promise<Product>;
  reserve(id: number, quantity: number): Promise<Product>;
  release(id: number, quantity: number): Promise<void>;
}
