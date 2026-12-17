import { DomainError } from '../../../shared/errors';
import { assertKopecks } from '../../../shared/money';
import { Currency, assertCurrency } from '../../../shared/currency';

/**
 * bounded context: catalog — доменная модель товара.
 * Цена хранится в копейках (целое число), остаток — целое число единиц.
 */

export type ProductId = string;

export interface ProductSnapshot {
  id: ProductId;
  name: string;
  description: string | null;
  priceKopecks: number;
  /** Валюта цены товара. */
  currency: Currency;
  stock: number;
  active: boolean;
  createdAt: Date;
}

export class Product {
  private constructor(private readonly props: ProductSnapshot) {}

  static create(input: {
    id: ProductId;
    name: string;
    priceKopecks: number;
    stock: number;
    description?: string | null;
    /** Валюта цены; по умолчанию RUB. */
    currency?: Currency;
  }): Product {
    const name = (input.name ?? '').trim();
    if (name.length < 1 || name.length > 200) {
      throw new DomainError('Название товара должно быть от 1 до 200 символов');
    }
    assertKopecks(input.priceKopecks);
    if (!Number.isInteger(input.stock) || input.stock < 0) {
      throw new DomainError('Остаток должен быть неотрицательным целым числом');
    }
    return new Product({
      id: input.id,
      name,
      description: input.description?.trim() || null,
      priceKopecks: input.priceKopecks,
      currency: input.currency !== undefined ? assertCurrency(input.currency) : 'RUB',
      stock: input.stock,
      active: true,
      createdAt: new Date(),
    });
  }

  static restore(snapshot: ProductSnapshot): Product {
    return new Product(snapshot);
  }

  /** Списание со склада. Бросает DomainError, если остатка недостаточно. */
  decreaseStock(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new DomainError('Количество должно быть положительным целым числом');
    }
    if (this.props.stock < quantity) {
      throw new DomainError(
        `Недостаточно остатка товара «${this.props.name}»: запрошено ${quantity}, доступно ${this.props.stock}`
      );
    }
    this.props.stock -= quantity;
  }

  /** Возврат остатков на склад (например, при отмене заказа). */
  increaseStock(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new DomainError('Количество должно быть положительным целым числом');
    }
    this.props.stock += quantity;
  }

  changePrice(newPriceKopecks: number): void {
    this.props.priceKopecks = assertKopecks(newPriceKopecks);
  }

  get id(): ProductId {
    return this.props.id;
  }
  get name(): string {
    return this.props.name;
  }
  get description(): string | null {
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
  get active(): boolean {
    return this.props.active;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
