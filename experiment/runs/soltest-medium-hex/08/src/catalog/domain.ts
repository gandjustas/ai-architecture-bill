import type { Currency } from '../shared/currency';
import { AppError } from '../shared/errors';

export type Product = { id: string; name: string; priceMinorUnits: number; currency: Currency; stock: number };
export const MAX_PRODUCT_VALUE = 2_147_483_647;

export function validateProduct(product: Product): Product {
  const name = product.name.trim();
  if (!name || name.length > 200) {
    throw new AppError('INVALID_INPUT', 'Product name must be 1–200 characters long');
  }
  for (const [field, value] of [['priceMinorUnits', product.priceMinorUnits], ['stock', product.stock]] as const) {
    if (!Number.isInteger(value) || value < 0 || value > MAX_PRODUCT_VALUE) {
      throw new AppError('INVALID_INPUT', `${field} must be a non-negative integer up to ${MAX_PRODUCT_VALUE}`);
    }
  }
  return { ...product, name };
}
