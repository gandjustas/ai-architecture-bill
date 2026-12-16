import { AppError } from '../../../shared/errors.js';
import { parseCurrency } from '../../../shared/money.js';
import type { Currency } from '../../../shared/money.js';
import { integerInRange, MAX_QUANTITY } from '../../../shared/values.js';

export interface Product {
  id: string;
  name: string;
  priceMinor: number;
  currency: Currency;
  stock: number;
}

export function newProduct(
  id: string,
  name: unknown,
  priceMinor: unknown,
  currency: unknown,
  stock: unknown,
): Product {
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (trimmedName.length === 0 || trimmedName.length > 200 || trimmedName.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Product name must be between 1 and 200 characters');
  }
  return {
    id,
    name: trimmedName,
    priceMinor: integerInRange(priceMinor, Number.MAX_SAFE_INTEGER, 'priceMinor'),
    currency: parseCurrency(currency),
    stock: integerInRange(stock, MAX_QUANTITY, 'stock'),
  };
}

export function reserveStock(product: Product, quantity: number): number {
  if (quantity > product.stock) {
    throw new AppError('CONFLICT', `Insufficient stock for product ${product.id}`);
  }
  return product.stock - quantity;
}
