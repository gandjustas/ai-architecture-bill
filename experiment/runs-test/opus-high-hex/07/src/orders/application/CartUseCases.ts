import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';
import type { Cart } from '../domain/Cart';
import { commonCurrency } from '../domain/currency';
import { MixedCurrenciesError, OutOfStockError, ProductUnavailableError } from '../domain/errors';
import type { CartRepository } from '../domain/repositories';
import type { CartDto } from './dto';
import type { CatalogGateway, CatalogProduct } from './ports';

async function toCartDto(cart: Cart, catalog: CatalogGateway): Promise<CartDto> {
  const items = cart.items;
  const products = new Map((await catalog.getProducts(items.map((i) => i.productId))).map((p) => [p.id, p]));
  let totalKopecks = 0;
  const currencies = new Set<Currency>();
  const lines = items.map((item) => {
    const product = products.get(item.productId);
    if (!product) {
      return {
        productId: item.productId,
        productName: null,
        unitPriceKopecks: null,
        currency: null,
        quantity: item.quantity,
        lineTotalKopecks: null,
        available: false,
      };
    }
    const lineTotalKopecks = product.priceKopecks * item.quantity;
    totalKopecks += lineTotalKopecks;
    currencies.add(product.currency);
    return {
      productId: item.productId,
      productName: product.name,
      unitPriceKopecks: product.priceKopecks,
      currency: product.currency,
      quantity: item.quantity,
      lineTotalKopecks,
      available: product.stock >= item.quantity,
    };
  });
  // Смешанные валюты возможны, только если цену товара перевели в другую валюту после добавления в корзину:
  // такую корзину нельзя оформить, а общая сумма не имеет смысла.
  const mixed = currencies.size > 1;
  return {
    items: lines,
    currency: mixed ? null : ([...currencies][0] ?? null),
    totalKopecks: mixed ? null : totalKopecks,
    mixedCurrencies: mixed,
  };
}

abstract class CartUseCase {
  constructor(
    protected readonly carts: CartRepository,
    protected readonly catalog: CatalogGateway,
  ) {}

  protected async loadProduct(productId: string): Promise<CatalogProduct> {
    const [product] = await this.catalog.getProducts([productId]);
    if (!product) throw new ProductUnavailableError(productId);
    return product;
  }

  protected assertInStock(product: CatalogProduct, quantity: number): void {
    if (quantity > product.stock) throw new OutOfStockError(product.id, quantity, product.stock);
  }

  /** Новый товар должен быть в той же валюте, что и остальные позиции корзины. */
  protected async assertSameCurrency(cart: Cart, product: CatalogProduct): Promise<void> {
    const others = cart.items.map((i) => i.productId).filter((id) => id !== product.id);
    const currencies = (await this.catalog.getProducts(others)).map((p) => p.currency);
    try {
      commonCurrency([...currencies, product.currency]);
    } catch (error) {
      if (error instanceof MixedCurrenciesError) {
        throw new MixedCurrenciesError([...new Set([...currencies, product.currency])].sort());
      }
      throw error;
    }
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
    const product = await this.loadProduct(productId);
    await this.assertSameCurrency(cart, product);
    this.assertInStock(product, cart.quantityOf(productId));
    await this.carts.save(cart);
    return this.view(cart);
  }
}

export class UpdateCartItem extends CartUseCase {
  async execute(actor: Actor, productId: string, quantity: number): Promise<CartDto> {
    const cart = await this.carts.get(actor.userId);
    cart.setQuantity(productId, quantity);
    if (quantity > 0) {
      const product = await this.loadProduct(productId);
      await this.assertSameCurrency(cart, product);
      this.assertInStock(product, quantity);
    }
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
