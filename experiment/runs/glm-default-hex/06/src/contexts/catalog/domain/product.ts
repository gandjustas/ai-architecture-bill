import { ValidationError } from '../../../shared/domain/errors';
import {
  Currency,
  MinorUnits,
  assertCurrency,
  assertMinorUnits,
} from '../../../shared/domain/money';
import { InsufficientStockError } from './errors';

export class Product {
  private constructor(
    public readonly id: string,
    public readonly title: string,
    public readonly description: string,
    public readonly priceMinor: MinorUnits,
    public readonly currency: Currency,
    private stockValue: number,
    public readonly createdAt: Date,
  ) {}

  get stock(): number {
    return this.stockValue;
  }

  static create(input: {
    id: string;
    title: string;
    description: string;
    priceMinor: MinorUnits;
    currency: Currency;
    stock: number;
    createdAt: Date;
  }): Product {
    const title = input.title.trim();
    if (title.length === 0) {
      throw new ValidationError('Product title is required');
    }
    if (title.length > 200) {
      throw new ValidationError('Product title must be at most 200 characters long');
    }
    assertMinorUnits(input.priceMinor, 'priceMinor');
    assertCurrency(input.currency);
    if (!Number.isInteger(input.stock) || input.stock < 0) {
      throw new ValidationError('Stock must be a non-negative integer');
    }
    const description = (input.description ?? '').trim();
    if (description.length > 2000) {
      throw new ValidationError('Description must be at most 2000 characters long');
    }
    return new Product(
      input.id,
      title,
      description,
      input.priceMinor,
      input.currency,
      input.stock,
      input.createdAt,
    );
  }

  /** Rebuilds a Product from persisted data (trusted source). */
  static rehydrate(input: {
    id: string;
    title: string;
    description: string;
    priceMinor: MinorUnits;
    currency: Currency;
    stock: number;
    createdAt: Date;
  }): Product {
    return new Product(
      input.id,
      input.title,
      input.description,
      input.priceMinor,
      input.currency,
      input.stock,
      input.createdAt,
    );
  }

  decreaseStock(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    if (quantity > this.stockValue) {
      throw new InsufficientStockError('Not enough stock', {
        productId: this.id,
        available: this.stockValue,
        requested: quantity,
      });
    }
    this.stockValue -= quantity;
  }

  increaseStock(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    this.stockValue += quantity;
  }
}
