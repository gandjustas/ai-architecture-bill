import { parseCurrency, type Currency } from '../../shared/domain/Currency';
import { ValidationError } from '../../shared/domain/errors';
import { assertNonNegativeInteger, assertPositiveInteger, requireNonBlank } from '../../shared/domain/Guard';
import { Money } from '../../shared/domain/Money';
import { InsufficientStockError } from './errors';

export interface ProductSnapshot {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Цена в минимальных единицах валюты (копейки, центы). */
  readonly priceMinor: number;
  readonly currency: Currency;
  readonly stock: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 5000;

/** Товар каталога: цена в одной из поддерживаемых валют и складской остаток (никогда не уходит в минус). */
export class Product {
  private constructor(
    readonly id: string,
    private name_: string,
    private description_: string,
    private price_: Money,
    private stock_: number,
    readonly createdAt: Date,
    private updatedAt_: Date,
  ) {}

  static create(params: {
    id: string;
    name: string;
    description?: string;
    priceMinor: number;
    currency: string;
    stock: number;
    now: Date;
  }): Product {
    assertNonNegativeInteger(params.stock, 'stock');
    return new Product(
      params.id,
      requireNonBlank(params.name, 'name', MAX_NAME_LENGTH),
      Product.validDescription(params.description ?? ''),
      Product.validPrice(params.priceMinor, params.currency),
      params.stock,
      params.now,
      params.now,
    );
  }

  static restore(s: ProductSnapshot): Product {
    return new Product(
      s.id,
      s.name,
      s.description,
      Money.of(s.priceMinor, s.currency),
      s.stock,
      s.createdAt,
      s.updatedAt,
    );
  }

  get name(): string {
    return this.name_;
  }

  get description(): string {
    return this.description_;
  }

  get price(): Money {
    return this.price_;
  }

  get stock(): number {
    return this.stock_;
  }

  get updatedAt(): Date {
    return this.updatedAt_;
  }

  rename(name: string, now: Date): void {
    this.name_ = requireNonBlank(name, 'name', MAX_NAME_LENGTH);
    this.updatedAt_ = now;
  }

  changeDescription(description: string, now: Date): void {
    this.description_ = Product.validDescription(description);
    this.updatedAt_ = now;
  }

  /** Цена меняется только вместе с валютой: сумма без валюты не имеет смысла. */
  changePrice(priceMinor: number, currency: string, now: Date): void {
    this.price_ = Product.validPrice(priceMinor, currency);
    this.updatedAt_ = now;
  }

  /** Инвентаризация: администратор задаёт фактический остаток. */
  setStock(quantity: number, now: Date): void {
    assertNonNegativeInteger(quantity, 'stock');
    this.stock_ = quantity;
    this.updatedAt_ = now;
  }

  /** Списание остатка под заказ. */
  reserve(quantity: number, now: Date): void {
    assertPositiveInteger(quantity, 'quantity');
    if (quantity > this.stock_) {
      throw new InsufficientStockError(this.id, quantity, this.stock_);
    }
    this.stock_ -= quantity;
    this.updatedAt_ = now;
  }

  /** Возврат остатка на склад (например, при отмене заказа). */
  release(quantity: number, now: Date): void {
    assertPositiveInteger(quantity, 'quantity');
    const next = this.stock_ + quantity;
    assertNonNegativeInteger(next, 'stock');
    this.stock_ = next;
    this.updatedAt_ = now;
  }

  toSnapshot(): ProductSnapshot {
    return {
      id: this.id,
      name: this.name_,
      description: this.description_,
      priceMinor: this.price_.amountMinor,
      currency: this.price_.currency,
      stock: this.stock_,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt_,
    };
  }

  private static validPrice(priceMinor: number, currency: string): Money {
    const price = Money.of(priceMinor, parseCurrency(currency), 'price');
    if (price.isZero()) throw new ValidationError('price must be greater than zero');
    return price;
  }

  private static validDescription(description: string): string {
    const trimmed = description.trim();
    if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
      throw new ValidationError(`description must be at most ${MAX_DESCRIPTION_LENGTH} characters long`);
    }
    return trimmed;
  }
}
