import { ConflictError, NotFoundError, ValidationError } from '../../shared/kernel/errors';
import { Currency } from '../../shared/kernel/money';
import { Principal } from '../../shared/kernel/principal';
import { Cart } from '../domain/Cart';
import { CartRepository, CatalogGateway } from './ports';

export interface CartItemView {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: Currency;
  quantity: number;
  lineTotalKopecks: number;
  available: number;
}

export interface CartView {
  items: CartItemView[];
  /** Валюта корзины (все товары в одной валюте); null, если корзина пуста. */
  currency: Currency | null;
  totalKopecks: number;
}

async function buildView(cart: Cart, catalog: CatalogGateway): Promise<CartView> {
  const products = await catalog.findProducts(cart.lines.map((l) => l.productId));
  const byId = new Map(products.map((p) => [p.productId, p] as const));
  const items: CartItemView[] = [];
  for (const line of cart.lines) {
    const product = byId.get(line.productId);
    if (!product) continue; // товар удалён из каталога - в корзине не показываем
    items.push({
      productId: line.productId,
      name: product.name,
      unitPriceKopecks: product.unitPriceKopecks,
      currency: product.currency,
      quantity: line.quantity,
      lineTotalKopecks: product.unitPriceKopecks * line.quantity,
      available: product.available,
    });
  }
  return {
    items,
    currency: items[0]?.currency ?? null,
    totalKopecks: items.reduce((sum, i) => sum + i.lineTotalKopecks, 0),
  };
}

/** Проверяет наличие товара и что его валюта совпадает с валютой остальных позиций корзины. */
async function assertCanHold(cart: Cart, catalog: CatalogGateway, productId: string, quantity: number): Promise<void> {
  const otherIds = cart.lines.map((l) => l.productId).filter((id) => id !== productId);
  const [products, others] = await Promise.all([catalog.findProducts([productId]), catalog.findProducts(otherIds)]);

  const product = products[0];
  if (!product) throw new NotFoundError('Product not found');
  if (quantity > product.available) {
    throw new ConflictError(
      `Not enough stock for "${product.name}": requested ${quantity}, available ${product.available}`,
      'INSUFFICIENT_STOCK',
    );
  }

  const cartCurrency = others[0]?.currency;
  if (cartCurrency && cartCurrency !== product.currency) {
    throw new ConflictError(
      `The cart contains items priced in ${cartCurrency}; "${product.name}" is priced in ${product.currency}. ` +
        'An order cannot mix currencies - check out or empty the cart first',
      'CURRENCY_MISMATCH',
    );
  }
}

export class GetCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(principal: Principal): Promise<CartView> {
    return buildView(await this.carts.findByCustomerId(principal.userId), this.catalog);
  }
}

export class AddToCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(principal: Principal, input: { productId: string; quantity: number }): Promise<CartView> {
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
      throw new ValidationError('quantity must be a positive integer');
    }
    const cart = await this.carts.findByCustomerId(principal.userId);
    await assertCanHold(cart, this.catalog, input.productId, cart.quantityOf(input.productId) + input.quantity);
    cart.add(input.productId, input.quantity);
    await this.carts.save(cart);
    return buildView(cart, this.catalog);
  }
}

export class SetCartItemQuantity {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  /** quantity = 0 удаляет позицию. */
  async execute(principal: Principal, input: { productId: string; quantity: number }): Promise<CartView> {
    const cart = await this.carts.findByCustomerId(principal.userId);
    if (input.quantity > 0) await assertCanHold(cart, this.catalog, input.productId, input.quantity);
    cart.setQuantity(input.productId, input.quantity);
    await this.carts.save(cart);
    return buildView(cart, this.catalog);
  }
}

export class RemoveFromCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(principal: Principal, productId: string): Promise<CartView> {
    const cart = await this.carts.findByCustomerId(principal.userId);
    cart.remove(productId);
    await this.carts.save(cart);
    return buildView(cart, this.catalog);
  }
}
