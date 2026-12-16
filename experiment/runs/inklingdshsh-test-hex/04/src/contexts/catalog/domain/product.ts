import { ValidationError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/currency.js';

export interface Product {
  id: string;
  name: string;
  /** Price stored in kopecks (minor units), integer. 1.00 RUB = 100 kopecks. */
  priceKopecks: number;
  /** Units currently in stock (integer >= 0). */
  stock: number;
  /** Currency the price is expressed in. */
  currency: Currency;
  createdAt: Date;
  updatedAt: Date;
}

export function assertValidPrice(price: unknown): asserts price is number {
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0) {
    throw new ValidationError('priceKopecks must be a non-negative integer (kopecks)');
  }
}

export function assertValidStock(stock: unknown): asserts stock is number {
  if (typeof stock !== 'number' || !Number.isInteger(stock) || stock < 0) {
    throw new ValidationError('stock must be a non-negative integer');
  }
}

export function assertValidProductName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || name.trim().length < 1 || name.trim().length > 200) {
    throw new ValidationError('name must be a non-empty string (max 200 chars)');
  }
}
