import { InsufficientStockError, ValidationError } from '../shared/errors';
import { Currency, isCurrency } from '../shared/currency';

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Price in minor units (kopecks for RUB, cents for USD/EUR). */
  readonly priceKopecks: number;
  /** Currency the price is denominated in. */
  readonly currency: Currency;
  readonly stock: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateProductInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly priceKopecks: number;
  readonly currency?: Currency;
  readonly stock?: number;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

export function createProduct(input: CreateProductInput): Product {
  if (!input.id) throw new ValidationError('Product id is required');
  if (!input.name || input.name.trim().length === 0) throw new ValidationError('Product name is required');
  if (!Number.isInteger(input.priceKopecks) || input.priceKopecks < 0) {
    throw new ValidationError('Price in kopecks must be a non-negative integer');
  }
  const currency = input.currency ?? 'RUB';
  if (!isCurrency(currency)) throw new ValidationError(`Unsupported currency: ${currency}`);
  const stock = input.stock ?? 0;
  if (!Number.isInteger(stock) || stock < 0) {
    throw new ValidationError('Stock must be a non-negative integer');
  }
  return {
    id: input.id,
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    priceKopecks: input.priceKopecks,
    currency,
    stock,
    createdAt: input.createdAt ?? new Date(),
    updatedAt: input.updatedAt ?? new Date(),
  };
}

/** Returns a new product with stock increased by delta (delta > 0). */
export function restockProduct(product: Product, delta: number): Product {
  if (!Number.isInteger(delta) || delta <= 0) throw new ValidationError('Restock delta must be a positive integer');
  return { ...product, stock: product.stock + delta, updatedAt: new Date() };
}

/** Returns a new product with stock decreased by delta (delta > 0). Throws if insufficient. */
export function reserveStock(product: Product, delta: number): Product {
  if (!Number.isInteger(delta) || delta <= 0) throw new ValidationError('Reservation delta must be a positive integer');
  if (product.stock < delta) throw new InsufficientStockError(product.id, delta, product.stock);
  return { ...product, stock: product.stock - delta, updatedAt: new Date() };
}
