import { Product } from '../../domain/product';
import { ProductRepository } from '../ports';
import { NotFoundError } from '../../../../shared/errors';

/** Use case: карточка товара. */
export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(id: string): Promise<Product> {
    const product = await this.products.findById(id);
    if (!product) throw new NotFoundError('Товар не найден');
    return product;
  }
}
