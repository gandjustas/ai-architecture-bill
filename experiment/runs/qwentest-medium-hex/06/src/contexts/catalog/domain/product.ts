import { Currency, parseCurrency } from '../../../shared/currency';
import { ValidationError } from '../../../shared/errors';

export interface Product {
  id: string;
  name: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
  createdAt: Date;
}

export interface NewProduct {
  name: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
}

export function validateNewProduct(input: {
  name: unknown;
  priceKopecks: unknown;
  currency?: unknown;
  stock: unknown;
}): NewProduct {
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    throw new ValidationError('product name is required');
  }
  if (!isKopecks(input.priceKopecks)) {
    throw new ValidationError('priceKopecks must be a non-negative integer');
  }
  const stock = input.stock;
  if (typeof stock !== 'number' || !Number.isInteger(stock) || stock < 0) {
    throw new ValidationError('stock must be a non-negative integer');
  }
  const currency = parseCurrency(input.currency ?? 'RUB');
  return { name: input.name.trim(), priceKopecks: input.priceKopecks, currency, stock };
}

function isKopecks(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
