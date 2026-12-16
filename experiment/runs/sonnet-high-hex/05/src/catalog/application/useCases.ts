import { NotFoundError } from '../../shared/kernel/errors';
import { Currency, parseCurrency } from '../../shared/kernel/money';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { Product, ProductPatch } from '../domain/Product';
import { ProductRepository } from './ports';

export interface ProductView {
  id: string;
  name: string;
  description: string;
  priceKopecks: number;
  currency: Currency;
  stock: number;
}

function toView(product: Product): ProductView {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceKopecks: product.priceKopecks,
    currency: product.currency,
    stock: product.stock,
  };
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    name: string;
    description?: string;
    priceKopecks: number;
    currency: string;
    stock: number;
  }): Promise<ProductView> {
    const product = Product.create({
      id: this.ids.next(),
      name: input.name,
      description: input.description ?? '',
      priceKopecks: input.priceKopecks,
      currency: parseCurrency(input.currency),
      stock: input.stock,
      createdAt: this.clock.now(),
    });
    await this.products.save(product);
    return toView(product);
  }
}

export class UpdateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly clock: Clock,
  ) {}

  async execute(id: string, patch: ProductPatch): Promise<ProductView> {
    const product = await this.products.findById(id);
    if (!product) throw new NotFoundError('Product not found');
    product.update(patch, this.clock.now());
    await this.products.save(product);
    return toView(product);
  }
}

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<ProductView[]> {
    return (await this.products.list()).map(toView);
  }
}

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(id: string): Promise<ProductView> {
    const product = await this.products.findById(id);
    if (!product) throw new NotFoundError('Product not found');
    return toView(product);
  }
}
