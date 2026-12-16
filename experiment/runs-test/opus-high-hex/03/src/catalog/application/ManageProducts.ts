import type { Clock, IdGenerator } from '../../shared/application/ports';
import { isAdmin, type Actor } from '../../shared/domain/Actor';
import { ForbiddenError } from '../../shared/domain/errors';
import { DEFAULT_CURRENCY } from '../../shared/domain/money';
import { Product, type ProductChanges } from '../domain/Product';
import { ProductNotFoundError } from '../domain/errors';
import type { ProductRepository } from '../domain/ProductRepository';
import { toProductDto, type ProductDto } from './dto';

function assertAdmin(actor: Actor): void {
  if (!isAdmin(actor)) throw new ForbiddenError('forbidden', 'Only administrators can manage the catalog');
}

export interface CreateProductCommand {
  name: string;
  description?: string;
  priceKopecks: number;
  /** RUB, USD или EUR; по умолчанию RUB. */
  currency?: string;
  stock: number;
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, cmd: CreateProductCommand): Promise<ProductDto> {
    assertAdmin(actor);
    const product = Product.create({
      id: this.ids.next(),
      ...cmd,
      currency: cmd.currency ?? DEFAULT_CURRENCY,
      now: this.clock.now(),
    });
    await this.products.save(product);
    return toProductDto(product);
  }
}

export class UpdateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, productId: string, changes: ProductChanges): Promise<ProductDto> {
    assertAdmin(actor);
    const product = await this.products.findById(productId);
    if (!product) throw new ProductNotFoundError(productId);
    product.update(changes, this.clock.now());
    await this.products.save(product);
    return toProductDto(product);
  }
}

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<ProductDto[]> {
    return (await this.products.list()).map(toProductDto);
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
