import { assertPermission, type Principal } from '../../shared/application/Principal';
import type { Clock, IdGenerator, Page, TransactionManager } from '../../shared/application/ports';
import { ValidationError } from '../../shared/domain/errors';
import { ProductNotFoundError } from '../domain/errors';
import { Product } from '../domain/Product';
import type { ProductRepository } from '../domain/ProductRepository';
import { toProductDto, type ProductDto } from './dto';

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(page: Page): Promise<ProductDto[]> {
    return (await this.products.list(page)).map(toProductDto);
  }
}

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(productId: string): Promise<ProductDto> {
    const product = await this.products.findById(productId);
    if (!product) throw new ProductNotFoundError(productId);
    return toProductDto(product);
  }
}

export interface CreateProductInput {
  readonly name: string;
  readonly description?: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  readonly priceMinor: number;
  readonly currency: string;
  readonly stock: number;
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, input: CreateProductInput): Promise<ProductDto> {
    assertPermission(principal, 'catalog.manage');
    const product = Product.create({ id: this.ids.newId(), ...input, now: this.clock.now() });
    await this.products.add(product);
    return toProductDto(product);
  }
}

export interface UpdateProductInput {
  readonly name?: string;
  readonly description?: string;
  /** Цена и валюта задаются только вместе. */
  readonly priceMinor?: number;
  readonly currency?: string;
  readonly stock?: number;
}

export class UpdateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, productId: string, input: UpdateProductInput): Promise<ProductDto> {
    assertPermission(principal, 'catalog.manage');
    if ((input.priceMinor === undefined) !== (input.currency === undefined)) {
      throw new ValidationError('priceMinor and currency must be provided together', 'PRICE_REQUIRES_CURRENCY');
    }
    return this.tx.runInTransaction(async () => {
      // Блокировка нужна, чтобы правка остатка не перетёрла параллельное списание под заказ.
      const [product] = await this.products.lockByIds([productId]);
      if (!product) throw new ProductNotFoundError(productId);
      const now = this.clock.now();
      if (input.name !== undefined) product.rename(input.name, now);
      if (input.description !== undefined) product.changeDescription(input.description, now);
      if (input.priceMinor !== undefined && input.currency !== undefined) {
        product.changePrice(input.priceMinor, input.currency, now);
      }
      if (input.stock !== undefined) product.setStock(input.stock, now);
      await this.products.update(product);
      return toProductDto(product);
    });
  }
}
