import { randomUUID } from 'crypto';
import { createProduct, Product } from '../../domain/catalog/product';
import { ProductRepository } from '../../domain/catalog/productRepository';
import { ValidationError } from '../../domain/shared/errors';
import { Currency, isCurrency } from '../../domain/shared/currency';

export interface CreateProductCommand {
  readonly name: string;
  readonly description?: string;
  /** Price in minor units (kopecks for RUB, cents for USD/EUR). */
  readonly priceKopecks: number;
  readonly currency?: Currency;
  readonly stock?: number;
}

export class CreateProductUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(command: CreateProductCommand): Promise<Product> {
    if (!command.name || !command.name.trim()) throw new ValidationError('name is required');
    if (!Number.isInteger(command.priceKopecks) || command.priceKopecks < 0) {
      throw new ValidationError('priceKopecks must be a non-negative integer');
    }
    if (command.currency !== undefined && !isCurrency(command.currency)) {
      throw new ValidationError('currency must be one of RUB, USD, EUR');
    }
    const product = createProduct({
      id: randomUUID(),
      name: command.name,
      description: command.description ?? '',
      priceKopecks: command.priceKopecks,
      currency: command.currency,
      stock: command.stock ?? 0,
    });
    return this.products.save(product);
  }
}
