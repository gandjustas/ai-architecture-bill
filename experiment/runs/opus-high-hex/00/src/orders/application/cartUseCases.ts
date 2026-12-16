import type { Principal } from '../../shared/application/Principal';
import type { TransactionManager } from '../../shared/application/ports';
import type { Cart } from '../domain/Cart';
import { QuantityExceedsStockError, UnknownProductError } from '../domain/errors';
import type { CartRepository } from '../domain/repositories';
import { buildCartDto, type CartDto } from './dto';
import type { CatalogGateway } from './ports';

/** Общая часть изменяющих корзину use cases: загрузить, изменить, сохранить в транзакции. */
abstract class CartCommand {
  constructor(
    protected readonly carts: CartRepository,
    protected readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
  ) {}

  protected async modify(principal: Principal, change: (cart: Cart) => Promise<void> | void): Promise<CartDto> {
    const cart = await this.tx.runInTransaction(async () => {
      const current = await this.carts.get(principal.userId);
      await change(current);
      await this.carts.save(current);
      return current;
    });
    return buildCartDto(cart, this.catalog);
  }

  /** Предварительная проверка остатка для удобства покупателя; окончательная — при оформлении. */
  protected async ensureAvailable(productId: string, quantity: number): Promise<void> {
    const [product] = await this.catalog.getProducts([productId]);
    if (!product) throw new UnknownProductError(productId);
    if (quantity > product.stock) throw new QuantityExceedsStockError(productId, product.stock);
  }
}

export class GetCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(principal: Principal): Promise<CartDto> {
    return buildCartDto(await this.carts.get(principal.userId), this.catalog);
  }
}

export class AddCartItem extends CartCommand {
  execute(principal: Principal, input: { productId: string; quantity: number }): Promise<CartDto> {
    return this.modify(principal, async (cart) => {
      cart.add(input.productId, input.quantity);
      await this.ensureAvailable(input.productId, cart.quantityOf(input.productId));
    });
  }
}

export class ChangeCartItemQuantity extends CartCommand {
  execute(principal: Principal, input: { productId: string; quantity: number }): Promise<CartDto> {
    return this.modify(principal, async (cart) => {
      cart.setQuantity(input.productId, input.quantity);
      await this.ensureAvailable(input.productId, input.quantity);
    });
  }
}

export class RemoveCartItem extends CartCommand {
  execute(principal: Principal, productId: string): Promise<CartDto> {
    return this.modify(principal, (cart) => cart.remove(productId));
  }
}

export class ClearCart extends CartCommand {
  execute(principal: Principal): Promise<CartDto> {
    return this.modify(principal, (cart) => cart.clear());
  }
}
