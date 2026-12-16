import { conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, assertNonNegativeInt, assertPositiveInt, Kopecks } from '../../shared/domain/money';

export interface ProductProps {
  id: string;
  name: string;
  priceKopecks: Kopecks;
  stock: number;
}

export class Product {
  private constructor(private readonly props: ProductProps) {}

  static create(props: { id: string; name: unknown; priceKopecks: unknown; stock: unknown }): Product {
    if (typeof props.name !== 'string' || props.name.trim().length === 0) {
      throw validation('name is required');
    }
    assertKopecks(props.priceKopecks, 'priceKopecks');
    assertNonNegativeInt(props.stock, 'stock');
    return new Product({ id: props.id, name: props.name.trim(), priceKopecks: props.priceKopecks, stock: props.stock });
  }

  static restore(props: ProductProps): Product {
    return new Product({ ...props });
  }

  get id() {
    return this.props.id;
  }
  get name() {
    return this.props.name;
  }
  get priceKopecks() {
    return this.props.priceKopecks;
  }
  get stock() {
    return this.props.stock;
  }

  /** Takes items off the shelf. Fails if not enough stock is available. */
  reserve(quantity: number): void {
    assertPositiveInt(quantity, 'quantity');
    if (quantity > this.props.stock) {
      throw conflict(`insufficient stock for product "${this.props.name}": requested ${quantity}, available ${this.props.stock}`);
    }
    this.props.stock -= quantity;
  }

  /** Puts previously reserved items back on the shelf. */
  release(quantity: number): void {
    assertPositiveInt(quantity, 'quantity');
    this.props.stock += quantity;
  }

  changeStock(stock: unknown): void {
    assertNonNegativeInt(stock, 'stock');
    this.props.stock = stock;
  }

  changePrice(priceKopecks: unknown): void {
    assertKopecks(priceKopecks, 'priceKopecks');
    this.props.priceKopecks = priceKopecks;
  }
}
