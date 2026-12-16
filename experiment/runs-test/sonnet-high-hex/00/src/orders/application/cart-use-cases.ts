import { notFoundError } from '../../shared/kernel/errors';
import { TransactionManager } from '../../shared/kernel/ports';
import { Principal, requireRole } from '../../shared/kernel/principal';
import { Cart } from '../domain/cart';
import { CartRepository, CatalogGateway } from './ports';

export interface CartItemView {
  readonly productId: string;
  readonly name: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  readonly lineTotalKopecks: number;
}

export interface CartView {
  readonly items: CartItemView[];
  readonly totalKopecks: number;
}

interface Deps {
  carts: CartRepository;
  catalog: CatalogGateway;
  tx: TransactionManager;
}

async function toView(cart: Cart, catalog: CatalogGateway): Promise<CartView> {
  const products = new Map(
    (await catalog.findProducts(cart.items.map((i) => i.productId))).map((p) => [p.id, p]),
  );
  const items: CartItemView[] = [];
  for (const line of cart.items) {
    const product = products.get(line.productId);
    if (!product) continue; // product vanished from the catalog
    items.push({
      productId: line.productId,
      name: product.name,
      unitPriceKopecks: product.priceKopecks,
      quantity: line.quantity,
      lineTotalKopecks: product.priceKopecks * line.quantity,
    });
  }
  return { items, totalKopecks: items.reduce((sum, i) => sum + i.lineTotalKopecks, 0) };
}

export class GetCart {
  constructor(private readonly deps: Deps) {}

  async execute(principal: Principal): Promise<CartView> {
    requireRole(principal, 'customer');
    return toView(await this.deps.carts.findByUserId(principal.userId), this.deps.catalog);
  }
}

export class AddToCart {
  constructor(private readonly deps: Deps) {}

  async execute(
    principal: Principal,
    input: { productId: string; quantity: unknown },
  ): Promise<CartView> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const [product] = await this.deps.catalog.findProducts([input.productId]);
      if (!product) {
        throw notFoundError('product_not_found', 'Product not found');
      }
      const cart = await this.deps.carts.loadForUpdate(principal.userId);
      cart.add(product.id, input.quantity);
      await this.deps.carts.save(cart);
      return toView(cart, this.deps.catalog);
    });
  }
}

export class SetCartItemQuantity {
  constructor(private readonly deps: Deps) {}

  async execute(
    principal: Principal,
    input: { productId: string; quantity: unknown },
  ): Promise<CartView> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const cart = await this.deps.carts.loadForUpdate(principal.userId);
      cart.setQuantity(input.productId, input.quantity);
      await this.deps.carts.save(cart);
      return toView(cart, this.deps.catalog);
    });
  }
}

export class RemoveFromCart {
  constructor(private readonly deps: Deps) {}

  async execute(principal: Principal, productId: string): Promise<CartView> {
    requireRole(principal, 'customer');
    return this.deps.tx.run(async () => {
      const cart = await this.deps.carts.loadForUpdate(principal.userId);
      cart.remove(productId);
      await this.deps.carts.save(cart);
      return toView(cart, this.deps.catalog);
    });
  }
}

export class ClearCart {
  constructor(private readonly deps: Deps) {}

  async execute(principal: Principal): Promise<void> {
    requireRole(principal, 'customer');
    await this.deps.tx.run(async () => {
      const cart = await this.deps.carts.loadForUpdate(principal.userId);
      cart.clear();
      await this.deps.carts.save(cart);
    });
  }
}
