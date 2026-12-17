/**
 * Product entity of the "catalog" bounded context.
 * Prices are stored in kopecks (integer minor units).
 */
export interface Product {
  id: string;
  name: string;
  priceCents: number;
  stock: number;
  createdAt: Date;
}