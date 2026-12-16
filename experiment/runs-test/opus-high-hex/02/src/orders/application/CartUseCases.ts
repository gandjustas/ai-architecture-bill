import type { Actor } from '../../shared/domain/Actor';
import type { Cart } from '../domain/Cart';
import { OutOfStockError, ProductUnavailableError } from '../domain/errors';
import type { CartRepository } from '../domain/repositories';
import type { CartDto } from './dto';
import type { CatalogGateway } from './ports';

async function toCartDto(cart: Cart, catalog: CatalogGateway): Promise<CartDto> {
  const items = cart.items;
  const products = new Map((await catalog.getProducts(items.map((i) => i.productId))).map((p) => [p.id, p]));
  let totalKopecks = 0;
  const lines = items.map((item) => {
    const product = products.get(item.productId);
    if (!product) {
      return { productId: item.productId, productName: null, unitPriceKopecks: null, quantity: item.quantity, lineTotalKopecks: null, available: false };
    }
    const lineTotalKopecks = product.priceKopecks * item.quantity;
    totalKopecks += lineTotalKopecks;
    return {
      productId: item.productId,
      productName: product.name,
      unitPriceKopecks: product.priceKopecks,
      quantity: item.quantity,
      lineTotalKopecks,
      available: product.stock >= item.quantity,
    };
  });
  return { items: lines, totalKopecks };
}

abstract class CartUseCase {
  constructor(
    protected readonly carts: CartRepository,
    protected readonly catalog: CatalogGateway,
  ) {}

  protected async ensureAvailable(productId: string, quantity: number): Promise<void> {
    const [product] = await this.catalog.getProducts([productId]);
    if (!product) throw new ProductUnavailableError(productId);
    if (quantity > product.stock) throw new OutOfStockError(productId, quantity, product.stock);
  }

  protected view(cart: Cart): Promise<CartDto> {
    return toCartDto(cart, this.catalog);
  }
}

export class GetCart extends CartUseCase {
  async execute(actor: Actor): Promise<CartDto> {
    return this.view(await this.carts.get(actor.userId));
  }
}

export class AddToCart extends CartUseCase {
  async execute(actor: Actor, productId: string, quantity: number): Promise<CartDto> {
    const cart = await this.carts.get(actor.userId);
    cart.add(productId, quantity);
    await this.ensureAvailable(productId, cart.quantityOf(productId));
    await this.carts.save(cart);
    return this.view(cart);
  }
}

export class UpdateCartItem extends CartUseCase {
  async execute(actor: Actor, productId: string, quantity: number): Promise<CartDto> {
    const cart = await this.carts.get(actor.userId);
    cart.setQuantity(productId, quantity);
    if (quantity > 0) await this.ensureAvailable(productId, quantity);
    await this.carts.save(cart);
    return this.view(cart);
  }
}

export class RemoveFromCart extends CartUseCase {
  async execute(actor: Actor, productId: string): Promise<CartDto> {
    const cart = await this.carts.get(actor.userId);
    cart.remove(productId);
    await this.carts.save(cart);
    return this.view(cart);
  }
}

export class ClearCart extends CartUseCase {
  async execute(actor: Actor): Promise<CartDto> {
    const cart = await this.carts.get(actor.userId);
    cart.clear();
    await this.carts.save(cart);
    return this.view(cart);
  }
}
