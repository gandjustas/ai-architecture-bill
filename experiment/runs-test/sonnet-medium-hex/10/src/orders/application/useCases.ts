import { Actor, can, requireAdmin } from '../../shared/domain/actor';
import { conflict, forbidden, notFound, requirePositiveInt, validation } from '../../shared/domain/errors';
import { Currency, formatMoney } from '../../shared/domain/currency';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { parseReturnItems, refundAmount } from '../domain/Returns';
import { parseDeliveryAddress } from '../domain/Address';
import { priceOrder } from '../domain/Pricing';
import { canCancel, canDeliver, canPay, canStartAssembly, validateCancelReason, Order, OrderItem, totalOf } from '../domain/Order';
import { CartRepository, CatalogGateway, Notifier, OrderRepository, PaymentRefunds } from './ports';

export interface CartView {
  items: { productId: string; name: string; priceCents: number; currency: Currency; quantity: number; lineTotalCents: number }[];
  totalCents: number;
  currency: Currency | null; // null for an empty cart
}

export class AddToCart {
  constructor(private cart: CartRepository, private catalog: CatalogGateway) {}
  async execute(actor: Actor, input: { productId: unknown; quantity: unknown }): Promise<CartView> {
    if (typeof input.productId !== 'string') throw validation('productId is required');
    const quantity = requirePositiveInt(input.quantity ?? 1, 'quantity', 10_000);
    const [p] = await this.catalog.findProducts([input.productId]);
    if (!p) throw notFound('product not found');
    // one cart (= one future order) holds a single currency
    const existing = await this.cart.getItems(actor.userId);
    if (existing.length) {
      const others = await this.catalog.findProducts(existing.map((l) => l.productId));
      const cartCurrency = others[0]?.currency;
      if (cartCurrency && cartCurrency !== p.currency) {
        throw conflict(`cart contains ${cartCurrency} items; cannot add an item priced in ${p.currency}`, 'currency_mismatch');
      }
    }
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
      return { productId: p.id, name: p.name, priceCents: p.priceCents, currency: p.currency, quantity: l.quantity, lineTotalCents: p.priceCents * l.quantity };
    });
    return { items, totalCents: items.reduce((s, i) => s + i.lineTotalCents, 0), currency: items[0]?.currency ?? null };
  }
}

export class Checkout {
  constructor(
    private cart: CartRepository, private orders: OrderRepository, private catalog: CatalogGateway,
    private ids: IdGenerator, private clock: Clock
  ) {}
  async execute(actor: Actor, input: { promoCode?: unknown; address?: unknown }): Promise<Order> {
    const address = parseDeliveryAddress(input.address);
    const promoCode = input.promoCode;
    const lines = await this.cart.getItems(actor.userId);
    if (lines.length === 0) throw validation('cart is empty', 'cart_empty');
    const products = new Map((await this.catalog.findProducts(lines.map((l) => l.productId))).map((p) => [p.id, p]));
    const items: OrderItem[] = lines.map((l) => {
      const p = products.get(l.productId);
      if (!p) throw conflict('a product in the cart no longer exists', 'product_unavailable');
      return { productId: p.id, name: p.name, priceCents: p.priceCents, currency: p.currency, quantity: l.quantity, returnedQuantity: 0 };
    });
    const currency = items[0].currency;
    if (items.some((i) => i.currency !== currency)) {
      throw conflict('an order cannot mix products priced in different currencies', 'currency_mismatch');
    }
    const pricing = priceOrder(totalOf(items), currency, promoCode); // validates the promo code before stock is touched
    const failed = await this.catalog.reserve(lines);
    if (failed.length) throw conflict(`insufficient stock for: ${failed.join(', ')}`, 'insufficient_stock');
    const order: Order = {
      id: this.ids.next(), userId: actor.userId, status: 'pending', items, ...pricing, currency, createdAt: this.clock.now(),
      assemblyStartedAt: null, cancelReason: null, paidCents: 0, refundedCents: 0, deliveryAddress: address, region: address.region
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
  if (!order || !can.viewOrder(actor, order)) throw notFound('order not found');
  return order;
}

export class CancelOrder {
  constructor(
    private orders: OrderRepository, private catalog: CatalogGateway,
    private refunds: PaymentRefunds, private notifier: Notifier
  ) {}
  async execute(actor: Actor, orderId: string, reasonInput: unknown): Promise<Order> {
    const order = assertAccess(actor, await this.orders.findById(orderId));
    // visible staff of the region (managers) may look, but only the owner or an administrator of the region may cancel
    if (!can.cancelOrder(actor, order)) throw forbidden('You cannot cancel this order');
    const reason = validateCancelReason(reasonInput);
    if (order.assemblyStartedAt) throw conflict('assembly has already started; the order can no longer be cancelled', 'assembly_started');
    if (!canCancel(order)) throw conflict(`order is ${order.status} and cannot be cancelled`, 'invalid_status');
    const hasPayments = order.paidCents > 0; // fully or partially paid
    if (hasPayments && !can.refund(actor)) throw forbidden('Your role cannot issue refunds');
    // atomic guard: loses the race against a concurrent payment, delivery, assembly start or cancellation
    if (!(await this.orders.cancel(order.id, order.status, reason, order.paidCents))) {
      throw conflict('order can no longer be cancelled', 'invalid_status');
    }
    let refund: { refundedCents: number; currency: Currency | null; methods: string[] } | null = null;
    if (hasPayments) {
      refund = await this.refunds.refundOrder(order.id, reason);
      const remaining = order.paidCents - refund.refundedCents;
      if (remaining > 0) {
        // some payments could not be refunded: keep the order alive with what is still held, so cancel can be retried
        await this.orders.reopen(order.id, order.status, remaining);
        throw conflict('the payment provider failed to refund some payments; the order was not cancelled', 'refund_failed');
      }
    }
    // units already returned by partial refunds are back on the shelf
    await this.catalog.release(order.items.map((i) => ({ productId: i.productId, quantity: i.quantity - i.returnedQuantity })).filter((i) => i.quantity > 0));
    const body = refund
      ? `Your order ${order.id} was cancelled. Refund of ${formatMoney(refund.refundedCents, refund.currency ?? order.currency)} is issued via ${refund.methods.join(', ')}. Reason: ${reason}`
      : `Your order ${order.id} was cancelled. Reason: ${reason}`;
    await this.notifier.notify(order.userId, 'Order cancelled', body).catch(() => undefined);
    return { ...order, status: 'cancelled', cancelReason: reason };
  }
}

export interface RefundItemsResult {
  orderId: string;
  refundedCents: number;
  currency: Currency;
  items: { productId: string; name: string; quantity: number }[];
  order: { status: Order['status']; heldCents: number; refundedCents: number };
}

/** Returns money for some items of a paid/delivered order without cancelling it; the items go back to stock. */
export class RefundOrderItems {
  constructor(
    private orders: OrderRepository, private catalog: CatalogGateway,
    private refunds: PaymentRefunds, private notifier: Notifier
  ) {}
  async execute(actor: Actor, orderId: string, input: { items?: unknown; reason?: unknown }): Promise<RefundItemsResult> {
    if (!can.partialRefundRole(actor)) throw forbidden('Only managers and administrators can refund items');
    const order = await this.orders.findById(orderId);
    if (!order || !can.viewOrder(actor, order)) throw notFound('order not found');
    const reason = validateCancelReason(input.reason);
    if (order.status !== 'paid' && order.status !== 'delivered') {
      throw conflict(`order is ${order.status}; only paid or delivered orders can be refunded`, 'invalid_status');
    }
    const items = parseReturnItems(input.items, order);
    const amount = refundAmount(order, items);
    if (amount > order.paidCents) throw conflict('refund would exceed the amount paid', 'refund_exceeds_paid');

    // reserve the units and the money first, so concurrent refunds cannot return more than was paid
    if (!(await this.orders.claimRefund(order.id, items, amount, order.refundedCents))) {
      throw conflict('the order was changed concurrently or the items were already returned; reload and retry', 'conflict');
    }
    let refunded = 0;
    if (amount > 0) {
      try {
        refunded = (await this.refunds.refundOrder(order.id, reason, amount)).refundedCents;
      } catch (e) {
        await this.orders.undoRefundClaim(order.id, items, amount);
        throw e;
      }
    }
    if (refunded < amount) {
      // the provider refunded only part of it: keep that money as refunded, make the items returnable again
      await this.orders.undoRefundClaim(order.id, items, amount - refunded);
      throw conflict('the payment provider failed to refund; nothing was returned to stock, retry the request', 'refund_failed');
    }
    await this.catalog.release(items);
    const named = items.map((i) => ({ ...i, name: order.items.find((l) => l.productId === i.productId)!.name }));
    await this.notifier.notify(order.userId, 'Partial refund',
      `Refund of ${formatMoney(amount, order.currency)} for ${named.map((i) => `${i.name} x${i.quantity}`).join(', ')} (order ${order.id}). Reason: ${reason}`
    ).catch(() => undefined);
    const fresh = (await this.orders.findById(order.id)) ?? order;
    return {
      orderId: order.id, refundedCents: amount, currency: order.currency, items: named,
      order: { status: fresh.status, heldCents: fresh.paidCents, refundedCents: fresh.refundedCents }
    };
  }
}

export class StartOrderAssembly {
  constructor(private orders: OrderRepository, private clock: Clock) {}
  async execute(actor: Actor, orderId: string): Promise<Order> {
    if (!can.startAssemblyRole(actor)) throw forbidden('Only managers and administrators can start assembly');
    const order = await this.orders.findById(orderId);
    if (!order || !can.viewOrder(actor, order)) throw notFound('order not found');
    const at = this.clock.now();
    if (!canStartAssembly(order) || !(await this.orders.startAssembly(order.id, at))) {
      throw conflict('assembly can be started once, for a pending or paid order', 'invalid_status');
    }
    return { ...order, assemblyStartedAt: at };
  }
}

export class MarkOrderDelivered {
  constructor(private orders: OrderRepository, private notifier: Notifier) {}
  async execute(actor: Actor, orderId: string): Promise<Order> {
    requireAdmin(actor);
    const order = await this.orders.findById(orderId);
    if (!order || !can.viewOrder(actor, order)) throw notFound('order not found');
    if (!canDeliver(order) || !(await this.orders.transition(order.id, 'paid', 'delivered'))) {
      throw conflict('only a paid order can be marked as delivered', 'invalid_status');
    }
    await this.notifier.notify(order.userId, 'Order delivered', `Your order ${order.id} was delivered.`).catch(() => undefined);
    return { ...order, status: 'delivered' };
  }
}

export class ListOrders {
  constructor(private orders: OrderRepository) {}
  execute(actor: Actor): Promise<Order[]> {
    return actor.role === 'admin' || actor.role === 'manager'
      ? this.orders.listVisibleToStaff(actor.userId, actor.region)
      : this.orders.listByUser(actor.userId);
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
  async getPayable(actor: Actor, orderId: string): Promise<{ id: string; totalCents: number; paidCents: number; currency: Currency; region: string }> {
    const order = await this.orders.findById(orderId);
    if (!order || order.userId !== actor.userId) throw notFound('order not found');
    if (!canPay(order)) throw conflict(`order is ${order.status} and cannot be paid`, 'invalid_status');
    return { id: order.id, totalCents: order.totalCents, paidCents: order.paidCents, currency: order.currency, region: order.region };
  }
  recordPayment(orderId: string, amountCents: number) {
    return this.orders.addPayment(orderId, amountCents);
  }
}
