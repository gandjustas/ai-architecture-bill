import { randomUUID } from 'crypto';
import { Actor, isAdmin } from '../shared/actor';
import { CURRENCIES, Currency, isCurrency } from '../shared/currency';
import { BadRequestError, ForbiddenError, NotFoundError } from '../shared/errors';
import { Product } from './product';
import { ProductRepository } from './ports';

function assertAdmin(actor: Actor): void {
  if (!isAdmin(actor)) {
    throw new ForbiddenError('Only administrators can manage the catalog');
  }
}

function assertPositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new BadRequestError(`${field} must be a non-negative integer`);
  }
  return value;
}

export interface CreateProductInput {
  name: string;
  priceCents: number;
  stock: number;
  /** Currency of the price; defaults to RUB. */
  currency?: string;
}

export class CreateProductUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(actor: Actor, input: CreateProductInput): Promise<Product> {
    assertAdmin(actor);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new BadRequestError('Product name is required');
    }
    const priceCents = assertPositiveInt(input.priceCents, 'priceCents');
    const stock = assertPositiveInt(input.stock, 'stock');

    let currency: Currency = 'RUB';
    if (input.currency !== undefined) {
      if (!isCurrency(input.currency)) {
        throw new BadRequestError(`Currency must be one of: ${CURRENCIES.join(', ')}`);
      }
      currency = input.currency;
    }

    const product: Product = {
      id: randomUUID(),
      name,
      priceCents,
      currency,
      stock,
      createdAt: new Date(),
    };
    await this.products.save(product);
    return product;
  }
}

export class ListProductsUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(): Promise<Product[]> {
    return this.products.findAll();
  }
}

export interface UpdateProductInput {
  name?: string;
  priceCents?: number;
  stock?: number;
  currency?: string;
}

export class UpdateProductUseCase {
  constructor(private readonly products: ProductRepository) {}

  async execute(actor: Actor, productId: string, input: UpdateProductInput): Promise<Product> {
    assertAdmin(actor);
    const existing = await this.products.findById(productId);
    if (!existing) {
      throw new NotFoundError('Product not found');
    }

    const updated: Product = { ...existing };
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) {
        throw new BadRequestError('Product name cannot be empty');
      }
      updated.name = name;
    }
    if (input.priceCents !== undefined) {
      updated.priceCents = assertPositiveInt(input.priceCents, 'priceCents');
    }
    if (input.stock !== undefined) {
      updated.stock = assertPositiveInt(input.stock, 'stock');
    }
    if (input.currency !== undefined) {
      if (!isCurrency(input.currency)) {
        throw new BadRequestError(`Currency must be one of: ${CURRENCIES.join(', ')}`);
      }
      updated.currency = input.currency;
    }
    await this.products.save(updated);
    return updated;
  }
}