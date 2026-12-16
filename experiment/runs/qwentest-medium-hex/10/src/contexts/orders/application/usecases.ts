import { randomUUID } from 'node:crypto';
import { Actor } from '../../../shared/actor';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors';
import { Transactor } from '../../../shared/transaction';
import { assertValidQuantity, CartItem } from '../domain/cart';
import { Currency } from '../../../shared/currency';
import { calculateDiscount, parsePromoCode } from '../domain/discount';
import {
  assertRefundableQuantities,
  itemRefundAmount,
  parseRefundItems,
  parseRefundReason,
  RefundItemRequest,
} from '../domain/refund';
import {
  assertCancellable,
  assertCanAccess,
  assertCanCancel,
  assertCanManage,
  assertCanRefundItems,
  buildOrderItems,
  Order,
  orderCurrency,
  orderTotal,
  parseCancellationReason,
  parseDeliveryAddress,
} from '../domain/order';
import { CartRepository, CatalogPort, OrderNotifier, OrderRepository, RefundPort } from './ports';

export interface CartView {
  items: Array<{
    productId: string;
    productName: string;
    priceKopecks: number;
    currency: Currency;
    quantity: number;
  }>;
  totalKopecks: number;
}

export class AddToCart {
  constructor(
    private readonly cart: CartRepository,
    private readonly catalog: CatalogPort,
  ) {}

  async execute(userId: string, input: { productId: unknown; quantity: unknown }): Promise<void> {
    if (typeof input.productId !== 'string' || input.productId.length === 0) {
      throw new ValidationError('productId is required');
    }
    assertValidQuantity(input.quantity);
    const products = await this.catalog.getProductsByIds([input.productId]);
    if (products.length === 0) {
      throw new NotFoundError('product not found');
    }
    await this.cart.add(userId, input.productId, input.quantity);
  }
}

export class UpdateCartItem {
  constructor(private readonly cart: CartRepository) {}

  async execute(userId: string, productId: string, input: { quantity: unknown }): Promise<void> {
    assertValidQuantity(input.quantity);
    await this.cart.setQuantity(userId, productId, input.quantity);
  }
}

export class RemoveCartItem {
  constructor(private readonly cart: CartRepository) {}

  execute(userId: string, productId: string): Promise<void> {
    return this.cart.remove(userId, productId);
  }
}

export class GetCart {
  constructor(
    private readonly cart: CartRepository,
    private readonly catalog: CatalogPort,
  ) {}

  async execute(userId: string): Promise<CartView> {
    const items = await this.cart.getItems(userId);
    return buildCartView(items, await this.catalog.getProductsByIds(items.map((i) => i.productId)));
  }
}

function buildCartView(
  items: CartItem[],
  products: Array<{ id: string; name: string; priceKopecks: number; currency: Currency }>,
): CartView {
  const byId = new Map(products.map((p) => [p.id, p]));
  const view = items.flatMap((item) => {
    const product = byId.get(item.productId);
    if (!product) return [];
    return [
      {
        productId: product.id,
        productName: product.name,
        priceKopecks: product.priceKopecks,
        currency: product.currency,
        quantity: item.quantity,
      },
    ];
  });
  return {
    items: view,
    totalKopecks: view.reduce((sum, i) => sum + i.priceKopecks * i.quantity, 0),
  };
}

export class Checkout {
  constructor(
    private readonly cart: CartRepository,
    private readonly catalog: CatalogPort,
    private readonly orders: OrderRepository,
    private readonly transactor: Transactor,
  ) {}

  execute(
    userId: string,
    input: { promoCode?: unknown; deliveryAddress?: unknown } = {},
  ): Promise<Order> {
    const promoCode = parsePromoCode(input.promoCode);
    const deliveryAddress = parseDeliveryAddress(input.deliveryAddress);
    return this.transactor.run(async () => {
      const cartItems = await this.cart.getItems(userId);
      const products = await this.catalog.getProductsByIds(cartItems.map((i) => i.productId));
      const items = buildOrderItems(cartItems, products);
      const currency = orderCurrency(products);
      const baseTotal = orderTotal(items);
      const discountKopecks = calculateDiscount(baseTotal, currency, promoCode);
      await this.catalog.reserveStock(items.map((i) => ({ productId: i.productId, quantity: i.quantity })));
      const order: Order = {
        id: randomUUID(),
        userId,
        items,
        totalKopecks: baseTotal - discountKopecks,
        discountKopecks,
        promoCode,
        currency,
        deliveryRegion: deliveryAddress.region,
        status: 'pending',
        assemblyStarted: false,
        createdAt: new Date(),
      };
      await this.orders.create(order);
      await this.cart.clear(userId);
      return order;
    });
  }
}

export interface CancelOrderResult {
  order: Order;
  refundedKopecks: number;
}

export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort,
    private readonly refunds: RefundPort,
    private readonly notifier: OrderNotifier,
    private readonly transactor: Transactor,
  ) {}

  async execute(actor: Actor, orderId: string, input: { reason: unknown }): Promise<CancelOrderResult> {
    const reason = parseCancellationReason(input.reason);
    const result = await this.transactor.run(async () => {
      const order = await this.orders.findById(orderId);
      if (!order) {
        throw new NotFoundError('order not found');
      }
      assertCanCancel(order, actor);
      assertCancellable(order);
      const { refundedKopecks } = await this.refunds.refundOrder(order.id, reason);
      await this.orders.updateStatus(order.id, order.status, 'cancelled');
      await this.catalog.releaseStock(
        order.items
          .map((i) => ({ productId: i.productId, quantity: i.quantity - i.refundedQuantity }))
          .filter((i) => i.quantity > 0),
      );
      return { order: { ...order, status: 'cancelled' as const }, refundedKopecks };
    });
    await this.notifier.orderCancelled({
      userId: result.order.userId,
      orderId: result.order.id,
      refundedKopecks: result.refundedKopecks,
      reason,
    });
    return result;
  }
}

export class StartAssembly {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    assertCanManage(order, actor);
    if (order.status !== 'pending' && order.status !== 'paid') {
      throw new ConflictError(`order is ${order.status} and assembly cannot be started`);
    }
    if (order.assemblyStarted) {
      throw new ConflictError('assembly already started');
    }
    await this.orders.markAssemblyStarted(orderId);
    return { ...order, assemblyStarted: true };
  }
}

export interface RefundItemsResult {
  refundedKopecks: number;
  items: RefundItemRequest[];
}

export class RefundOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort,
    private readonly refunds: RefundPort,
    private readonly transactor: Transactor,
  ) {}

  execute(
    actor: Actor,
    orderId: string,
    input: { items?: unknown; reason?: unknown },
  ): Promise<RefundItemsResult> {
    const items = parseRefundItems(input.items);
    const reason = parseRefundReason(input.reason);
    return this.transactor.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order) {
        throw new NotFoundError('order not found');
      }
      assertCanRefundItems(order, actor);
      if (order.status === 'cancelled') {
        throw new ConflictError('order is cancelled and cannot be refunded');
      }
      assertRefundableQuantities(order, items);
      const amount = itemRefundAmount(order, items);
      if (amount <= 0) {
        throw new ConflictError('refund amount is zero');
      }
      const { refundedKopecks } = await this.refunds.refundAmount(order.id, amount, reason);
      await this.orders.addRefundedQuantities(order.id, items);
      await this.catalog.releaseStock(items);
      return { refundedKopecks, items };
    });
  }
}

export class DeliverOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    assertCanManage(order, actor);
    if (order.status !== 'paid') {
      throw new ConflictError(`order is ${order.status} and cannot be delivered`);
    }
    await this.orders.updateStatus(orderId, 'paid', 'delivered');
    return { ...order, status: 'delivered' };
  }
}

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  execute(actor: Actor): Promise<Order[]> {
    return actor.role === 'customer'
      ? this.orders.listByUser(actor.userId)
      : this.orders.listByRegion(actor.region ?? '');
  }
}

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    assertCanAccess(order, actor);
    return order;
  }
}

/** Internal use case exposed to the payments context through its OrdersPort. */
export class FindOrderById {
  constructor(private readonly orders: OrderRepository) {}

  execute(orderId: string): Promise<Order | null> {
    return this.orders.findById(orderId);
  }
}

/** Internal use case exposed to the payments context; locks the order row inside a transaction. */
export class FindOrderByIdForUpdate {
  constructor(private readonly orders: OrderRepository) {}

  execute(orderId: string): Promise<Order | null> {
    return this.orders.findByIdForUpdate(orderId);
  }
}

/** Internal use case exposed to the payments context through its OrdersPort. */
export class MarkOrderPaid {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<void> {
    const updated = await this.orders.updateStatus(orderId, 'pending', 'paid');
    if (!updated) {
      throw new ConflictError('order is not pending');
    }
  }
}
