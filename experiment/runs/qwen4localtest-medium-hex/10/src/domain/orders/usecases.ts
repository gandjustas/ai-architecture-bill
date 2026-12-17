import { randomUUID } from 'crypto';
import { Actor, canViewAllOrders, DEFAULT_REGION, isAdmin, isSameRegion } from '../shared/actor';
import { Currency, formatAmount, MIN_PAYABLE_AMOUNTS } from '../shared/currency';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  OutOfStockError,
  PaymentDeclinedError,
} from '../shared/errors';
import { createOrder, Order, OrderItem, PROMO_CODES } from './order';
import {
  CartRepository,
  CatalogGateway,
  CatalogProductInfo,
  OrderNotifier,
  OrderRepository,
  PaymentService,
} from './ports';

function assertQuantity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new BadRequestError('Quantity must be a positive integer');
  }
  return value;
}

// ---------------------------------------------------------------- cart ----

export class GetCartUseCase {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor) {
    return this.carts.get(actor.id);
  }
}

export class AddToCartUseCase {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor, input: { productId: string; quantity: number }): Promise<void> {
    const quantity = assertQuantity(input?.quantity);
    const product = await this.catalog.getProduct(String(input?.productId ?? ''));
    if (!product) {
      throw new NotFoundError('Product not found');
    }
    await this.carts.addItem(actor.id, { productId: product.id, quantity });
  }
}

export class RemoveFromCartUseCase {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor, productId: string): Promise<void> {
    await this.carts.removeItem(actor.id, productId);
  }
}

export class ClearCartUseCase {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor): Promise<void> {
    await this.carts.clear(actor.id);
  }
}

// ------------------------------------------------------------ checkout ----

export interface CheckoutInput {
  /** Optional promo code entered by the buyer at checkout. */
  promoCode?: string;
  /**
   * Delivery region taken from the delivery address the buyer provides
   * at checkout. Defaults to DEFAULT_REGION when omitted.
   */
  deliveryRegion?: string;
}

export class CheckoutUseCase {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  /**
   * Converts the cart into a pending order.
   *
   * Stock is reserved item by item through the CatalogGateway (atomic
   * conditional updates). If any reservation fails, previously reserved
   * quantities are released back (compensating action), so the catalog
   * stock stays consistent.
   *
   * The order total is computed with discounts (see the order domain);
   * an unknown promo code is rejected.
   */
  async execute(actor: Actor, input: CheckoutInput = {}): Promise<Order> {
    // Validate the promo code early: unknown codes are rejected.
    let promoCode: string | null = null;
    if (typeof input.promoCode === 'string' && input.promoCode.trim()) {
      promoCode = input.promoCode.trim().toUpperCase();
      if (!(promoCode in PROMO_CODES)) {
        throw new BadRequestError(`Unknown promo code: ${promoCode}`);
      }
    }

    // The order's delivery region comes from the buyer's delivery address.
    let deliveryRegion = DEFAULT_REGION;
    if (input.deliveryRegion !== undefined) {
      if (typeof input.deliveryRegion !== 'string' || !input.deliveryRegion.trim()) {
        throw new BadRequestError('Delivery region must be a non-empty string');
      }
      deliveryRegion = input.deliveryRegion.trim();
    }

    const cart = await this.carts.get(actor.id);
    if (cart.items.length === 0) {
      throw new BadRequestError('Cart is empty');
    }

    const reserved: { productId: string; quantity: number }[] = [];
    const items: OrderItem[] = [];

    const releaseAll = async (): Promise<void> => {
      for (const r of reserved) {
        await this.catalog.release(r.productId, r.quantity);
      }
    };

    // First pass: validate products and currency consistency. All items of
    // one order must be denominated in the same currency.
    const validated: { product: CatalogProductInfo; quantity: number }[] = [];
    let currency: Currency | null = null;
    for (const item of cart.items) {
      const quantity = assertQuantity(item.quantity);
      const product = await this.catalog.getProduct(item.productId);
      if (!product) {
        throw new NotFoundError(`Product ${item.productId} not found`);
      }
      if (currency === null) {
        currency = product.currency;
      } else if (product.currency !== currency) {
        throw new BadRequestError(
          `Cannot mix different currencies in one order (${currency} and ${product.currency})`,
        );
      }
      validated.push({ product, quantity });
    }

    // Second pass: reserve stock item by item.
    for (const { product, quantity } of validated) {
      try {
        await this.catalog.reserve(product.id, quantity);
        reserved.push({ productId: product.id, quantity });
      } catch (error) {
        if (error instanceof OutOfStockError) {
          // Compensating action: give back everything reserved so far.
          await releaseAll();
        }
        throw error;
      }
      items.push({
        productId: product.id,
        name: product.name,
        priceCents: product.priceCents,
        quantity,
      });
    }

    const order = createOrder(actor.id, items, randomUUID(), currency!, promoCode, deliveryRegion);
    try {
      await this.orders.save(order);
    } catch (error) {
      await releaseAll();
      throw error;
    }
    await this.carts.clear(actor.id);
    return order;
  }
}

// --------------------------------------------------------------- pay -----

export interface PayOrderInput {
  method?: string;
  /**
   * Partial payment amount in minor units. When omitted, the whole
   * remaining amount of the order is paid.
   */
  amountCents?: number;
  cardNumber?: string;
  payerEmail?: string;
}

export class PayOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentService,
  ) {}

  /**
   * The buyer selects the payment method: card or PayPal. An order can be
   * paid in several parts, possibly with different methods; it becomes
   * paid once the sum of successful payments reaches the order total.
   * Overpayment is forbidden.
   */
  async execute(actor: Actor, orderId: string, input: PayOrderInput): Promise<Order> {
    const order = await this.loadOwnOrder(actor, orderId);
    if (order.status !== 'pending') {
      throw new ConflictError(`Only pending orders can be paid (current status: ${order.status})`);
    }

    // Business rule: an order cannot be paid below the minimum amount
    // (100 RUB or the 2 USD / 2 EUR equivalent, in minor units).
    const minAmount = MIN_PAYABLE_AMOUNTS[order.currency];
    if (order.totalCents < minAmount) {
      throw new BadRequestError(
        `Order total ${formatAmount(order.totalCents, order.currency)} is below the minimum ` +
          `payable amount ${formatAmount(minAmount, order.currency)}`,
      );
    }

    const method = input?.method;
    if (method !== 'card' && method !== 'paypal') {
      throw new BadRequestError('Payment method must be "card" or "paypal"');
    }
    if (method === 'card' && (typeof input.cardNumber !== 'string' || !input.cardNumber)) {
      throw new BadRequestError('cardNumber is required for card payments');
    }
    if (method === 'paypal' && (typeof input.payerEmail !== 'string' || !input.payerEmail)) {
      throw new BadRequestError('payerEmail is required for PayPal payments');
    }

    // Determine the payment amount: the requested part or the remainder.
    const paidCents = await this.payments.paidAmount({ orderId: order.id });
    const remainingCents = order.totalCents - paidCents;
    let amountCents = remainingCents;
    if (input.amountCents !== undefined) {
      if (typeof input.amountCents !== 'number' || !Number.isInteger(input.amountCents) || input.amountCents <= 0) {
        throw new BadRequestError('Payment amount must be a positive integer');
      }
      if (input.amountCents > remainingCents) {
        throw new BadRequestError(
          `Payment amount ${formatAmount(input.amountCents, order.currency)} exceeds the ` +
            `remaining order amount ${formatAmount(remainingCents, order.currency)}`,
        );
      }
      amountCents = input.amountCents;
    }

    const result = await this.payments.pay({
      orderId: order.id,
      amountCents,
      currency: order.currency,
      method,
      cardNumber: input.cardNumber,
      payerEmail: input.payerEmail,
    });

    if (!result.approved) {
      throw new PaymentDeclinedError();
    }

    // The order becomes paid once successful payments cover the total.
    const newPaidCents = await this.payments.paidAmount({ orderId: order.id });
    if (newPaidCents >= order.totalCents) {
      await this.orders.setStatus(order.id, 'paid');
      return { ...order, status: 'paid' };
    }
    return order;
  }

  private async loadOwnOrder(actor: Actor, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.id && !isAdmin(actor)) {
      throw new ForbiddenError('This order belongs to another user');
    }
    return order;
  }
}

// ------------------------------------------------------------ cancel -----

export class CancelOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly payments: PaymentService,
    private readonly notifier: OrderNotifier,
  ) {}

  /**
   * Cancels an order. The canceller provides the reason, which is passed
   * into the refund record and the buyer notification.
   *
   * Cancellation is allowed only while assembly has not started:
   * - delivered orders cannot be cancelled;
   * - already cancelled orders cannot be cancelled again;
   * - once assembly has started, neither paid nor unpaid orders can be
   *   cancelled;
   * - pending orders are cancelled without a refund, paid orders are
   *   refunded through the provider the buyer paid with.
   * Stock is always returned in every successful case.
   */
  async execute(actor: Actor, orderId: string, reason: string): Promise<Order> {
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new BadRequestError('Cancellation reason is required');
    }
    const trimmedReason = reason.trim();

    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.id) {
      // Only administrators may cancel orders of other users, and only
      // within their own region.
      if (!isAdmin(actor) || !isSameRegion(actor, order.deliveryRegion)) {
        throw new ForbiddenError('This order belongs to another user or region');
      }
    }
    if (order.status === 'delivered') {
      throw new ConflictError('Delivered orders cannot be cancelled');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('Order is already cancelled');
    }
    if (order.assemblyStarted) {
      throw new ConflictError(
        'Order assembly has already started, the order can no longer be cancelled',
      );
    }

    const wasPaid = order.status === 'paid';
    if (wasPaid) {
      // Refund through the provider the buyer actually paid with,
      // recording the cancellation reason. Earlier partial refunds have
      // already reduced the amount left to refund.
      await this.payments.refund({ orderId: order.id, reason: trimmedReason });
    }

    // Return stock only for positions not already returned through
    // earlier partial refunds.
    const refunded = await this.payments.refundedQuantities({ orderId: order.id });
    const alreadyReturned = new Map(refunded.map((item) => [item.productId, item.quantity]));
    for (const item of order.items) {
      const toRelease = item.quantity - (alreadyReturned.get(item.productId) ?? 0);
      if (toRelease > 0) {
        await this.catalog.release(item.productId, toRelease);
      }
    }
    await this.orders.setStatus(order.id, 'cancelled');

    await this.notifier.notifyOrderCancelled({
      userId: order.userId,
      orderId: order.id,
      totalCents: order.totalCents,
      currency: order.currency,
      refunded: wasPaid,
      reason: trimmedReason,
    });

    return { ...order, status: 'cancelled' };
  }
}

export interface RefundOrderItemsInput {
  orderId: string;
  items: Array<{ productId: string; quantity: number }>;
  reason?: string;
}

export interface RefundOrderItemsResult {
  amountCents: number;
  currency: Currency;
  refundedCount: number;
  items: Array<{ productId: string; quantity: number }>;
}

/**
 * Refunds money for selected positions of a paid order WITHOUT cancelling
 * the order. Available to managers and administrators, and only for orders
 * of their own region.
 *
 * Rules:
 * - the refund amount is the sum of the returned lines reduced by the
 *   proportional share of the order discount;
 * - an order may have several refunds, together not exceeding the paid
 *   amount (the payments context enforces the cap);
 * - returned quantities may not exceed the ordered quantities minus what
 *   was already returned through earlier refunds;
 * - returned positions are put back into stock.
 */
export class RefundOrderItemsUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly payments: PaymentService,
  ) {}

  async execute(actor: Actor, input: RefundOrderItemsInput): Promise<RefundOrderItemsResult> {
    if (actor.role !== 'admin' && actor.role !== 'manager') {
      throw new ForbiddenError('Only managers and administrators can refund order items');
    }

    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (!isSameRegion(actor, order.deliveryRegion)) {
      throw new ForbiddenError('This order belongs to another region');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('Cancelled orders cannot be refunded');
    }
    if (order.status !== 'paid' && order.status !== 'delivered') {
      throw new ConflictError('Only paid orders can be refunded');
    }

    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new BadRequestError('At least one order item must be returned');
    }

    // Validate the returned quantities against the order and earlier refunds.
    const refunded = await this.payments.refundedQuantities({ orderId: order.id });
    const alreadyReturned = new Map(refunded.map((item) => [item.productId, item.quantity]));
    const requested = new Map<string, number>();
    for (const entry of input.items) {
      if (typeof entry !== 'object' || entry === null || typeof entry.productId !== 'string') {
        throw new BadRequestError('Item must contain productId and quantity');
      }
      const quantity = assertQuantity(entry.quantity);
      const orderItem = order.items.find((item) => item.productId === entry.productId);
      if (!orderItem) {
        throw new BadRequestError(`Order has no item: ${entry.productId}`);
      }
      const total = (requested.get(entry.productId) ?? 0) + quantity;
      const limit = orderItem.quantity - (alreadyReturned.get(entry.productId) ?? 0);
      if (total > limit) {
        throw new BadRequestError(
          `Cannot refund more than the remaining ordered quantity of item ${entry.productId}`,
        );
      }
      requested.set(entry.productId, total);
    }

    // The refund amount is the sum of the returned lines, reduced by the
    // proportional share of the order discount.
    const returnedCents = [...requested.entries()].reduce((sum, [productId, quantity]) => {
      const item = order.items.find((orderItem) => orderItem.productId === productId)!;
      return sum + item.priceCents * quantity;
    }, 0);
    let amountCents = returnedCents;
    if (order.subtotalCents > 0 && order.discountCents > 0) {
      amountCents =
        returnedCents -
        Math.round((order.discountCents * returnedCents) / order.subtotalCents);
    }
    if (amountCents <= 0) {
      throw new BadRequestError('Nothing to refund for the returned items');
    }

    const items = [...requested.entries()].map(([productId, quantity]) => ({ productId, quantity }));
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    const { refundedCount } = await this.payments.refundAmount({
      orderId: order.id,
      amountCents,
      reason,
      items,
    });

    // Returned positions go back into stock.
    for (const item of items) {
      await this.catalog.release(item.productId, item.quantity);
    }

    return { amountCents, currency: order.currency, refundedCount, items };
  }
}

// ----------------------------------------------------------- assembly -----

export class StartAssemblyUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /**
   * Starts the assembly stage (only an administrator may do this).
   * Once started, the order can no longer be cancelled.
   */
  async execute(actor: Actor, orderId: string): Promise<Order> {
    if (!isAdmin(actor)) {
      throw new ForbiddenError('Only administrators can start order assembly');
    }
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.status === 'cancelled' || order.status === 'delivered') {
      throw new ConflictError(
        `Assembly cannot be started for an order in status ${order.status}`,
      );
    }
    if (order.assemblyStarted) {
      throw new ConflictError('Assembly has already been started for this order');
    }
    await this.orders.setAssemblyStarted(order.id, true);
    return { ...order, assemblyStarted: true };
  }
}

// ----------------------------------------------------------- deliver -----

export class MarkOrderDeliveredUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /** Only an administrator may mark a paid order as delivered. */
  async execute(actor: Actor, orderId: string): Promise<Order> {
    if (!isAdmin(actor)) {
      throw new ForbiddenError('Only administrators can deliver orders');
    }
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.status !== 'paid') {
      throw new ConflictError(`Only paid orders can be delivered (current status: ${order.status})`);
    }
    await this.orders.setStatus(order.id, 'delivered');
    return { ...order, status: 'delivered' };
  }
}

// -------------------------------------------------------------- view ----

export class ListOrdersUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /**
   * Buyers (and support) see only their own orders;
   * administrators and managers see all orders of their region.
   */
  async execute(actor: Actor): Promise<Order[]> {
    return canViewAllOrders(actor)
      ? this.orders.findByRegion(actor.region)
      : this.orders.findByUser(actor.id);
  }
}

export class GetOrderUseCase {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== actor.id) {
      if (!canViewAllOrders(actor)) {
        throw new ForbiddenError('This order belongs to another user');
      }
      if (!isSameRegion(actor, order.deliveryRegion)) {
        throw new ForbiddenError('This order belongs to another region');
      }
    }
    return order;
  }
}