import { Actor } from '../../shared/domain/actor';
import { conflict, notFound, requirePositiveInt, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { canCancel, canPay, Order, OrderItem, totalOf } from '../domain/Order';
import { CartRepository, CatalogGateway, OrderRepository } from './ports';

export interface CartView {
  items: { productId: string; name: string; priceCents: number; quantity: number; lineTotalCents: number }[];
  totalCents: number;
}

export class AddToCart {
  constructor(private cart: CartRepository, private catalog: CatalogGateway) {}
  async execute(actor: Actor, input: { productId: unknown; quantity: unknown }): Promise<CartView> {
    if (typeof input.productId !== 'string') throw validation('productId is required');
    const quantity = requirePositiveInt(input.quantity ?? 1, 'quantity', 10_000);
    const [p] = await this.catalog.findProducts([input.productId]);
    if (!p) throw notFound('product not found');
    await this.cart.addItem(actor.userId, p.id, quantity);
    return new GetCart(this.cart, this.catalog).execute(actor);
  }
}

export class RemoveFromCart {
  constructor(private cart: CartRepository, private catalog: CatalogGateway) {}
  async execute(actor: Actor, productId: string): Promise<CartView> {
    if (!(await this.cart.removeItem(actor.userId, productId))) throw notFound('item not in cart');
    return new GetCart(this.cart, this.catalog).execute(actor);
  }
}

export class GetCart {
  constructor(private cart: CartRepository, private catalog: CatalogGateway) {}
  async execute(actor: Actor): Promise<CartView> {
    const lines = await this.cart.getItems(actor.userId);
    const products = new Map((await this.catalog.findProducts(lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const items = lines.filter((l) => products.has(l.productId)).map((l) => {
      const p = products.get(l.productId)!;
      return { productId: p.id, name: p.name, priceCents: p.priceCents, quantity: l.quantity, lineTotalCents: p.priceCents * l.quantity };
    });
    return { items, totalCents: items.reduce((s, i) => s + i.lineTotalCents, 0) };
  }
}

export class Checkout {
  constructor(
    private cart: CartRepository, private orders: OrderRepository, private catalog: CatalogGateway,
    private ids: IdGenerator, private clock: Clock
  ) {}
  async execute(actor: Actor): Promise<Order> {
    const lines = await this.cart.getItems(actor.userId);
    if (lines.length === 0) throw validation('cart is empty', 'cart_empty');
    const products = new Map((await this.catalog.findProducts(lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const items: OrderItem[] = lines.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw conflict('a product in the cart no longer exists', 'product_unavailable');
      return { productId: p.id, name: p.name, priceCents: p.priceCents, quantity: l.quantity };
    });
    const failed = await this.catalog.reserve(lines);
    if (failed.length) throw conflict(`insufficient stock for: ${failed.join(', ')}`, 'insufficient_stock');
    const order: Order = {
      id: this.ids.next(), userId: actor.userId, status: 'pending', items, totalCents: totalOf(items), createdAt: this.clock.now()
    };
    try {
      await this.orders.create(order);
    } catch (e) {
      await this.catalog.release(lines); // compensate
      throw e;
    }
    await this.cart.clear(actor.userId);
    return order;
  }
}

function assertAccess(actor: Actor, order: Order | null): Order {
  if (!order || (actor.role !== 'admin' && order.userId !== actor.userId)) throw notFound('order not found');
  return order;
}

export class CancelOrder {
  constructor(private orders: OrderRepository, private catalog: CatalogGateway) {}
  async execute(actor: Actor, orderId: string): Promise<Order> {
    const order = assertAccess(actor, await this.orders.findById(orderId));
    if (!canCancel(order)) throw conflict(`order is ${order.status} and cannot be cancelled`, 'invalid_status');
    // atomic guard: loses the race against a concurrent payment or cancellation
    if (!(await this.orders.transition(order.id, 'pending', 'cancelled'))) {
      throw conflict('order can no longer be cancelled', 'invalid_status');
    }
    await this.catalog.release(order.items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
    return { ...order, status: 'cancelled' };
  }
}

export class ListOrders {
  constructor(private orders: OrderRepository) {}
  execute(actor: Actor): Promise<Order[]> {
    return actor.role === 'admin' ? this.orders.listAll() : this.orders.listByUser(actor.userId);
  }
}

export class GetOrder {
  constructor(private orders: OrderRepository) {}
  async execute(actor: Actor, id: string): Promise<Order> {
    return assertAccess(actor, await this.orders.findById(id));
  }
}

/** Public API of the orders context for the payments context (consumed through an adapter). */
export class OrderPaymentService {
  constructor(private orders: OrderRepository) {}
  async getPayable(actor: Actor, orderId: string): Promise<{ id: string; totalCents: number }> {
    const order = await this.orders.findById(orderId);
    if (!order || order.userId !== actor.userId) throw notFound('order not found');
    if (!canPay(order)) throw conflict(`order is ${order.status} and cannot be paid`, 'invalid_status');
    return { id: order.id, totalCents: order.totalCents };
  }
  markPaid(orderId: string): Promise<boolean> {
    return this.orders.transition(orderId, 'pending', 'paid');
  }
}
