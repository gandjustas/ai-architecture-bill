import { Product } from '../../domain/product';
import { ProductRepository } from '../ports';
import { Currency } from '../../../../shared/currency';
import { randomId } from '../../../../shared/ids';

export interface CreateProductInput {
  name: string;
  priceKopecks: number;
  stock: number;
  description?: string | null;
  currency?: Currency;
}

/** Use case: создание товара (только администратор — проверка роли на уровне HTTP). */
export class CreateProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(input: CreateProductInput): Promise<Product> {
    const product = Product.create({
      id: randomId(),
      name: input.name,
      priceKopecks: input.priceKopecks,
      stock: input.stock,
      description: input.description,
      currency: input.currency,
    });
    await this.products.save(product);
    return product;
  }
}
