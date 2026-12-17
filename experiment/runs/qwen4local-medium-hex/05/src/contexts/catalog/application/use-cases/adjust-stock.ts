import { Product } from '../../domain/product';
import { ProductRepository } from '../ports';
import { NotFoundError, ValidationError } from '../../../../shared/errors';

export interface AdjustStockInput {
  productId: string;
  /** Положительное число — приход, отрицательное — списание. */
  delta: number;
}

/** Use case: изменение остатка на складе (администратор). */
export class AdjustStock {
  constructor(private readonly products: ProductRepository) {}

  async execute(input: AdjustStockInput): Promise<Product> {
    if (!Number.isInteger(input.delta)) {
      throw new ValidationError('Изменение остатка должно быть целым числом');
    }
    const product = await this.products.findById(input.productId);
    if (!product) throw new NotFoundError('Товар не найден');

    if (input.delta > 0) product.increaseStock(input.delta);
    else if (input.delta < 0) product.decreaseStock(-input.delta);

    await this.products.save(product);
    return product;
  }
}
