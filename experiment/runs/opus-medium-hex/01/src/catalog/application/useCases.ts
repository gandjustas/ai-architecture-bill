import { Actor, assertAdmin } from '../../shared/domain/actor';
import { NotFoundError } from '../../shared/domain/errors';
import { Money } from '../../shared/domain/money';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { Product } from '../domain/product';
import { ProductRepository } from './ports';

export interface ProductView {
  id: string;
  name: string;
  description: string;
  priceKopecks: number;
  stock: number;
}

export function toProductView(product: Product): ProductView {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceKopecks: product.price.kopecks,
    stock: product.stock,
  };
}

export interface CreateProductCommand {
  name: string;
  description?: string;
  priceKopecks: number;
  stock: number;
}

export class CreateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, command: CreateProductCommand): Promise<ProductView> {
    assertAdmin(actor);
    const product = Product.create({
      id: this.ids.next(),
      name: command.name,
      description: command.description,
      price: Money.ofKopecks(command.priceKopecks),
      stock: command.stock,
      now: this.clock.now(),
    });
    await this.products.save(product);
    return toProductView(product);
  }
}

export interface UpdateProductCommand {
  name?: string;
  description?: string;
  priceKopecks?: number;
  stock?: number;
}

export class UpdateProduct {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionRunner,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, productId: string, command: UpdateProductCommand): Promise<ProductView> {
    assertAdmin(actor);
    return this.tx.run(async () => {
      const product = await this.products.findById(productId, { forUpdate: true });
      if (!product) {
        throw new NotFoundError('Товар не найден', 'PRODUCT_NOT_FOUND');
      }
      const now = this.clock.now();
      if (command.name !== undefined) product.rename(command.name, now);
      if (command.description !== undefined) product.describe(command.description, now);
      if (command.priceKopecks !== undefined) product.changePrice(Money.ofKopecks(command.priceKopecks), now);
      if (command.stock !== undefined) product.setStock(command.stock, now);
      await this.products.save(product);
      return toProductView(product);
    });
  }
}

export class ListProducts {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<ProductView[]> {
    return (await this.products.list()).map(toProductView);
  }
}

export class GetProduct {
  constructor(private readonly products: ProductRepository) {}

  async execute(productId: string): Promise<ProductView> {
    const product = await this.products.findById(productId);
    if (!product) {
      throw new NotFoundError('Товар не найден', 'PRODUCT_NOT_FOUND');
    }
    return toProductView(product);
  }
}
