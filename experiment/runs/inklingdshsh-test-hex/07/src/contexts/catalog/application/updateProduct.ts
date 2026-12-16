import { NotFoundError, ValidationError } from '../../../shared/errors.js';
import { assertValidCurrency } from '../../../shared/currency.js';
import {
  assertValidPrice,
  assertValidProductName,
  assertValidStock,
  type Product,
} from '../domain/product.js';
import type { ProductsRepository } from '../ports/productRepository.js';

export interface UpdateProductDeps {
  products: ProductsRepository;
}

export class UpdateProduct {
  constructor(private readonly deps: UpdateProductDeps) {}

  async execute(
    id: string,
    input: { name?: unknown; priceKopecks?: unknown; stock?: unknown; currency?: unknown },
  ): Promise<Product> {
    const existing = await this.deps.products.findById(id);
    if (!existing) {
      throw new NotFoundError('product not found');
    }

    const patch: Partial<Pick<Product, 'name' | 'priceKopecks' | 'stock' | 'currency'>> = {};
    if (input.name !== undefined) {
      assertValidProductName(input.name);
      patch.name = input.name.trim();
    }
    if (input.priceKopecks !== undefined) {
      assertValidPrice(input.priceKopecks);
      patch.priceKopecks = input.priceKopecks;
    }
    if (input.stock !== undefined) {
      assertValidStock(input.stock);
      patch.stock = input.stock;
    }
    if (input.currency !== undefined) {
      assertValidCurrency(input.currency);
      patch.currency = input.currency;
    }
    if (Object.keys(patch).length === 0) {
      throw new ValidationError('nothing to update');
    }

    return this.deps.products.update(id, patch);
  }
}
