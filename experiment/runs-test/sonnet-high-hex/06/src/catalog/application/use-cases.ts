import { notFoundError, validationError } from '../../shared/kernel/errors';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { Currency } from '../../shared/kernel/money';
import { Principal, requireRole } from '../../shared/kernel/principal';
import { Product, ProductChanges } from '../domain/product';
import { ProductRepository } from './ports';

export interface ProductView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Price in minor units of `currency` (kopecks for RUB, cents for USD/EUR). */
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
}

export const toProductView = (product: Product): ProductView => ({
  id: product.id,
  name: product.name,
  description: product.description,
  priceKopecks: product.priceKopecks,
  currency: product.currency,
  stock: product.stock,
});

export class CreateProduct {
  constructor(
    private readonly deps: { products: ProductRepository; ids: IdGenerator; clock: Clock },
  ) {}

  async execute(
    principal: Principal,
    input: {
      name: unknown;
      description?: unknown;
      priceKopecks: unknown;
      currency?: unknown;
      stock: unknown;
    },
  ): Promise<ProductView> {
    requireRole(principal, 'admin');
    const product = Product.create({
      id: this.deps.ids.next(),
      name: input.name,
      description: input.description,
      priceKopecks: input.priceKopecks,
      currency: input.currency,
      stock: input.stock,
      now: this.deps.clock.now(),
    });
    await this.deps.products.add(product);
    return toProductView(product);
  }
}

export class UpdateProduct {
  constructor(private readonly deps: { products: ProductRepository; clock: Clock }) {}

  async execute(
    principal: Principal,
    productId: string,
    changes: ProductChanges,
  ): Promise<ProductView> {
    requireRole(principal, 'admin');
    if (Object.values(changes).every((value) => value === undefined)) {
      throw validationError('empty_update', 'Nothing to update');
    }
    const [product] = await this.deps.products.findByIdsForUpdate([productId]);
    if (!product) {
      throw notFoundError('product_not_found', 'Product not found');
    }
    product.update(changes, this.deps.clock.now());
    await this.deps.products.save(product);
    return toProductView(product);
  }
}

export class ListProducts {
  constructor(private readonly deps: { products: ProductRepository }) {}

  async execute(): Promise<ProductView[]> {
    return (await this.deps.products.findAll()).map(toProductView);
  }
}

export class GetProduct {
  constructor(private readonly deps: { products: ProductRepository }) {}

  async execute(productId: string): Promise<ProductView> {
    const product = await this.deps.products.findById(productId);
    if (!product) {
      throw notFoundError('product_not_found', 'Product not found');
    }
    return toProductView(product);
  }
}
