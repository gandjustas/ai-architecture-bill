import { randomUUID } from 'node:crypto';
import { Currency } from '../../../../shared/domain/money';
import { assertValidProductFields, Product } from '../../domain/product';
import { ProductRepository } from '../ports/product-repository';

export interface CreateProductInput {
  name: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
}

export class CreateProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(input: CreateProductInput): Promise<Product> {
    const name = input.name.trim();
    assertValidProductFields(name, input.priceKopecks, input.stock);
    const product: Product = {
      id: randomUUID(),
      name,
      priceKopecks: input.priceKopecks,
      currency: input.currency,
      stock: input.stock,
    };
    await this.products.add(product);
    return product;
  }
}
