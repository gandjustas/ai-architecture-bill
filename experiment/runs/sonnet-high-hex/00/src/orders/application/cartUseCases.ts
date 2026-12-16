import { ConflictError, NotFoundError, ValidationError } from '../../shared/kernel/errors';
import { Principal } from '../../shared/kernel/principal';
import { Cart } from '../domain/Cart';
import { CartRepository, CatalogGateway } from './ports';

export interface CartItemView {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
  available: number;
}

export interface CartView {
  items: CartItemView[];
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
      quantity: line.quantity,
      lineTotalKopecks: product.unitPriceKopecks * line.quantity,
      available: product.available,
    });
  }
  return { items, totalKopecks: items.reduce((sum, i) => sum + i.lineTotalKopecks, 0) };
}

async function assertAvailable(catalog: CatalogGateway, productId: string, quantity: number): Promise<void> {
  const [product] = await catalog.findProducts([productId]);
  if (!product) throw new NotFoundError('Product not found');
  if (quantity > product.available) {
    throw new ConflictError(
      `Not enough stock for "${product.name}": requested ${quantity}, available ${product.available}`,
      'INSUFFICIENT_STOCK',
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
    await assertAvailable(this.catalog, input.productId, cart.quantityOf(input.productId) + input.quantity);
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
    if (input.quantity > 0) await assertAvailable(this.catalog, input.productId, input.quantity);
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
