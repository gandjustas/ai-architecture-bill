import { Actor } from '../../shared/domain/actor';
import { ConflictError, NotFoundError } from '../../shared/domain/errors';
import { TransactionRunner } from '../../shared/application/ports';
import { Cart } from '../domain/cart';
import { CartRepository, CatalogGateway, CatalogProduct } from './ports';
import { CartView } from './views';

async function buildCartView(cart: Cart, catalog: CatalogGateway): Promise<CartView> {
  const lines = cart.lines;
  const products = new Map((await catalog.findProducts(lines.map((l) => l.productId))).map((p) => [p.productId, p]));
  let totalKopecks = 0;
  const items = lines.map((line) => {
    const product = products.get(line.productId);
    if (!product) {
      return { productId: line.productId, name: null, unitPriceKopecks: null, quantity: line.quantity, lineTotalKopecks: null, available: false };
    }
    const lineTotalKopecks = product.priceKopecks * line.quantity;
    totalKopecks += lineTotalKopecks;
    return {
      productId: line.productId,
      name: product.name,
      unitPriceKopecks: product.priceKopecks,
      quantity: line.quantity,
      lineTotalKopecks,
      available: product.stock >= line.quantity,
    };
  });
  return { items, totalKopecks };
}

async function requireProduct(catalog: CatalogGateway, productId: string): Promise<CatalogProduct> {
  const [product] = await catalog.findProducts([productId]);
  if (!product) {
    throw new NotFoundError('Товар не найден', 'PRODUCT_NOT_FOUND');
  }
  return product;
}

function assertInStock(product: CatalogProduct, quantity: number): void {
  if (quantity > product.stock) {
    throw new ConflictError(
      `Недостаточно товара «${product.name}» на складе: доступно ${product.stock}`,
      'INSUFFICIENT_STOCK',
    );
  }
}

export class GetCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor): Promise<CartView> {
    return buildCartView(await this.carts.get(actor.userId), this.catalog);
  }
}

export class AddItemToCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionRunner,
  ) {}

  async execute(actor: Actor, productId: string, quantity: number): Promise<CartView> {
    const product = await requireProduct(this.catalog, productId);
    const cart = await this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId, { forUpdate: true });
      cart.add(productId, quantity);
      assertInStock(product, cart.quantityOf(productId));
      await this.carts.save(cart);
      return cart;
    });
    return buildCartView(cart, this.catalog);
  }
}

export class ChangeCartItemQuantity {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionRunner,
  ) {}

  async execute(actor: Actor, productId: string, quantity: number): Promise<CartView> {
    const product = await requireProduct(this.catalog, productId);
    const cart = await this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId, { forUpdate: true });
      cart.changeQuantity(productId, quantity);
      assertInStock(product, quantity);
      await this.carts.save(cart);
      return cart;
    });
    return buildCartView(cart, this.catalog);
  }
}

export class RemoveItemFromCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionRunner,
  ) {}

  async execute(actor: Actor, productId: string): Promise<CartView> {
    const cart = await this.tx.run(async () => {
      const cart = await this.carts.get(actor.userId, { forUpdate: true });
      cart.remove(productId);
      await this.carts.save(cart);
      return cart;
    });
    return buildCartView(cart, this.catalog);
  }
}

export class ClearCart {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor): Promise<void> {
    await this.carts.save(Cart.empty(actor.userId));
  }
}
