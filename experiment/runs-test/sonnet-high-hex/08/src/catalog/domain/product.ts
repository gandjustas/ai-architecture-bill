import { conflictError } from '../../shared/kernel/errors';
import { Currency, DEFAULT_CURRENCY, parseCurrency } from '../../shared/kernel/money';
import { requireInteger, requireText } from '../../shared/kernel/validation';

export const MAX_PRICE_KOPECKS = 1_000_000_000_000; // 10 billion roubles
export const MAX_STOCK = 1_000_000_000;

export interface ProductProps {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Price in minor units of `currency` (kopecks / cents), an integer. */
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ProductChanges {
  name?: unknown;
  description?: unknown;
  priceKopecks?: unknown;
  currency?: unknown;
  stock?: unknown;
}

function validated(input: {
  name: unknown;
  description?: unknown;
  priceKopecks: unknown;
  currency?: unknown;
  stock: unknown;
}) {
  const description =
    input.description === undefined || input.description === null
      ? ''
      : typeof input.description === 'string'
        ? input.description.slice(0, 5000)
        : requireText(input.description, 'description', 5000);
  return {
    name: requireText(input.name, 'name', 200),
    description,
    priceKopecks: requireInteger(input.priceKopecks, 'priceKopecks', {
      min: 1,
      max: MAX_PRICE_KOPECKS,
    }),
    currency: input.currency === undefined ? DEFAULT_CURRENCY : parseCurrency(input.currency),
    stock: requireInteger(input.stock, 'stock', { min: 0, max: MAX_STOCK }),
  };
}

export class Product {
  private props: ProductProps;

  private constructor(props: ProductProps) {
    this.props = props;
  }

  static create(input: {
    id: string;
    name: unknown;
    description?: unknown;
    priceKopecks: unknown;
    currency?: unknown;
    stock: unknown;
    now: Date;
  }): Product {
    const data = validated(input);
    return new Product({ id: input.id, ...data, createdAt: input.now, updatedAt: input.now });
  }

  static restore(props: ProductProps): Product {
    return new Product(props);
  }

  get id(): string {
    return this.props.id;
  }
  get name(): string {
    return this.props.name;
  }
  get description(): string {
    return this.props.description;
  }
  get priceKopecks(): number {
    return this.props.priceKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get stock(): number {
    return this.props.stock;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  update(changes: ProductChanges, now: Date): void {
    const data = validated({
      name: changes.name ?? this.props.name,
      description: changes.description ?? this.props.description,
      priceKopecks: changes.priceKopecks ?? this.props.priceKopecks,
      currency: changes.currency ?? this.props.currency,
      stock: changes.stock ?? this.props.stock,
    });
    this.props = { ...this.props, ...data, updatedAt: now };
  }

  /** Takes `quantity` units out of stock. */
  reserve(quantity: number, now: Date): void {
    requireInteger(quantity, 'quantity', { min: 1 });
    if (quantity > this.props.stock) {
      throw conflictError(
        'insufficient_stock',
        `Not enough stock for "${this.props.name}": requested ${quantity}, available ${this.props.stock}`,
      );
    }
    this.props = { ...this.props, stock: this.props.stock - quantity, updatedAt: now };
  }

  /** Puts `quantity` units back into stock. */
  release(quantity: number, now: Date): void {
    requireInteger(quantity, 'quantity', { min: 1 });
    this.props = { ...this.props, stock: this.props.stock + quantity, updatedAt: now };
  }
}
