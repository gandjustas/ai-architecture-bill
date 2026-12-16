import { Actor } from '../../shared/domain/actor';
import { ConflictError, NotFoundError } from '../../shared/domain/errors';
import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { TransactionRunner } from '../../shared/application/ports';
import { Cart } from '../domain/cart';
import { MixedCurrenciesError, singleCurrencyOf } from '../domain/currencyPolicy';
import { CartRepository, CatalogGateway, CatalogProduct } from './ports';
import { CartLineView, CartView } from './views';

async function buildCartView(cart: Cart, catalog: CatalogGateway): Promise<CartView> {
  const lines = cart.lines;
  const products = new Map((await catalog.findProducts(lines.map((l) => l.productId))).map((p) => [p.productId, p]));
  const items: CartLineView[] = [];
  const totals: Money[] = [];
  for (const line of lines) {
    const product = products.get(line.productId);
    if (!product) {
      items.push({ productId: line.productId, name: null, unitPrice: null, quantity: line.quantity, lineTotal: null, available: false });
      continue;
    }
    const lineTotal = product.price.multiply(line.quantity);
    totals.push(lineTotal);
    items.push({
      productId: line.productId,
      name: product.name,
      unitPrice: product.price.toDto(),
      quantity: line.quantity,
      lineTotal: lineTotal.toDto(),
      available: product.stock >= line.quantity,
    });
  }

  let currency: Currency | null;
  try {
    currency = singleCurrencyOf(totals.map((t) => t.currency));
  } catch (error) {
    if (!(error instanceof MixedCurrenciesError)) throw error;
    return { items, currency: null, total: null, mixedCurrencies: true };
  }
  const total = currency ? totals.reduce((sum, t) => sum.add(t), Money.zero(currency)).toDto() : null;
  return { items, currency, total, mixedCurrencies: false };
}

/** Добавляемый товар должен быть в той же валюте, что и остальная корзина. */
async function assertCartCurrency(cart: Cart, catalog: CatalogGateway): Promise<void> {
  const products = await catalog.findProducts(cart.lines.map((l) => l.productId));
  singleCurrencyOf(products.map((p) => p.price.currency));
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
      await assertCartCurrency(cart, this.catalog);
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
