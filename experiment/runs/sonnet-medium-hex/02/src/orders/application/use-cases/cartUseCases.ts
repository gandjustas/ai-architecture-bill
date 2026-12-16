import { NotFoundError } from '../../../shared/domain/errors';
import { Actor } from '../../../shared/domain/ports';
import { CartRepository, CatalogPort } from '../ports/ports';

export interface CartView {
  items: { productId: string; name: string; unitPriceKopecks: number; quantity: number; lineKopecks: number }[];
  totalKopecks: number;
}

async function buildView(carts: CartRepository, catalog: CatalogPort, userId: string): Promise<CartView> {
  const cart = await carts.get(userId);
  const products = new Map((await catalog.getProducts(cart.list().map(i => i.productId))).map(p => [p.id, p]));
  const items = cart.list().flatMap(i => {
    const p = products.get(i.productId);
    return p ? [{
      productId: i.productId, name: p.name, unitPriceKopecks: p.priceKopecks,
      quantity: i.quantity, lineKopecks: p.priceKopecks * i.quantity,
    }] : [];
  });
  return { items, totalKopecks: items.reduce((s, i) => s + i.lineKopecks, 0) };
}

export class GetCart {
  constructor(private carts: CartRepository, private catalog: CatalogPort) {}
  execute(actor: Actor) { return buildView(this.carts, this.catalog, actor.userId); }
}

export class AddToCart {
  constructor(private carts: CartRepository, private catalog: CatalogPort) {}
  async execute(actor: Actor, productId: string, quantity: number): Promise<CartView> {
    if ((await this.catalog.getProducts([productId])).length === 0) throw new NotFoundError('Товар не найден');
    const cart = await this.carts.get(actor.userId);
    cart.add(productId, quantity);
    await this.carts.save(cart);
    return buildView(this.carts, this.catalog, actor.userId);
  }
}

export class RemoveFromCart {
  constructor(private carts: CartRepository, private catalog: CatalogPort) {}
  async execute(actor: Actor, productId: string, quantity?: number): Promise<CartView> {
    const cart = await this.carts.get(actor.userId);
    cart.remove(productId, quantity);
    await this.carts.save(cart);
    return buildView(this.carts, this.catalog, actor.userId);
  }
}
