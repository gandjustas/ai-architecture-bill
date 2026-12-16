import { randomUUID } from 'crypto';
import { createProduct, Product } from '../../domain/catalog/product';
import { ProductRepository } from '../../domain/catalog/productRepository';
import { ValidationError } from '../../domain/shared/errors';

export interface CreateProductCommand {
  readonly name: string;
  readonly description?: string;
  /** Price in kopecks. */
  readonly priceKopecks: number;
  readonly stock?: number;
}

export class CreateProductUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(command: CreateProductCommand): Promise<Product> {
    if (!command.name || !command.name.trim()) throw new ValidationError('name is required');
    if (!Number.isInteger(command.priceKopecks) || command.priceKopecks < 0) {
      throw new ValidationError('priceKopecks must be a non-negative integer');
    }
    const product = createProduct({
      id: randomUUID(),
      name: command.name,
      description: command.description ?? '',
      priceKopecks: command.priceKopecks,
      stock: command.stock ?? 0,
    });
    return this.products.save(product);
  }
}
