import { ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';

export interface Product {
  id: string;
  name: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
}

export function assertValidProductFields(name: string, priceKopecks: number, stock: number): void {
  if (name.trim() === '') {
    throw new ValidationError('Product name must not be empty');
  }
  if (!Number.isSafeInteger(priceKopecks) || priceKopecks < 0) {
    throw new ValidationError('Price must be a non-negative integer amount of kopecks');
  }
  if (!Number.isSafeInteger(stock) || stock < 0) {
    throw new ValidationError('Stock must be a non-negative integer');
  }
}

export interface StockItem {
  productId: string;
  quantity: number;
}

export function assertValidStockItems(items: StockItem[]): void {
  if (items.length === 0) {
    throw new ValidationError('Stock items must not be empty');
  }
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
  }
}
