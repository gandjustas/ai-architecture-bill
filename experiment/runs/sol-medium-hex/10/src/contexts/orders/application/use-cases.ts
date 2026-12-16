import { requireActorRegion } from '../../../shared/access.js';
import type { Actor } from '../../../shared/access.js';
import { AppError } from '../../../shared/errors.js';
import { integerInRange, MAX_QUANTITY } from '../../../shared/values.js';
import {
  beginCancellation, finishCancellation, markAssemblyStarted, markDelivered, parsePromoCode, paymentAmountMinor,
  placeOrder, recordPayment, requireCartItems,
} from '../domain/order.js';
import type { Order, OrderPaymentRecord } from '../domain/order.js';
import { parseReturnItems, parseReturnReason, planReturn, unreturnedItems } from '../domain/order-return.js';
import type { OrderReturn } from '../domain/order-return.js';
import { parseShippingAddress } from '../domain/shipping-address.js';
import type {
  CartCatalog, CartReader, OrderNotificationReader, OrderPayment, OrderPayments,
  OrderReader, OrderRefunds, OrderScope, OrderUnitOfWork,
} from './ports.js';

export class CartUseCases {
  constructor(
    private readonly carts: CartReader,
    private readonly transactions: OrderUnitOfWork,
    private readonly catalog: CartCatalog,
  ) {}

  get(buyerId: string) {
    return this.carts.getItems(buyerId);
  }

  async setItem(buyerId: string, productId: string, input: unknown): Promise<void> {
    const quantity = integerInRange(input, MAX_QUANTITY, 'quantity');
    if (quantity > 0) {
      await this.catalog.requireProduct(productId);
    }

    await this.transactions.run(async ({ carts }) => {
      await carts.lock(buyerId);
      if (quantity === 0) {
        await carts.removeItem(buyerId, productId);
      } else {
        await carts.setItem(buyerId, { productId, quantity });
      }
    });
  }
}

function existingOrder(order: Order | undefined): Order {
  if (!order) {
    throw new AppError('NOT_FOUND', 'Order not found');
  }
  return order;
}

function orderScope(actor: Actor): OrderScope {
  if (actor.role === 'buyer') {
    return { buyerId: actor.id };
  }
  if (actor.role === 'admin' || actor.role === 'manager') {
    return { region: requireActorRegion(actor) };
  }
  throw new AppError('FORBIDDEN', 'Insufficient permissions');
}

function fulfillmentScope(actor: Actor): OrderScope {
  if (actor.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Insufficient permissions');
  }
  return { region: requireActorRegion(actor) };
}

export class OrderUseCases {
  constructor(
    private readonly orders: OrderReader,
    private readonly transactions: OrderUnitOfWork,
    private readonly payments: OrderPayments,
    private readonly refunds: OrderRefunds,
    private readonly notifications: OrderNotificationReader,
    private readonly nextId: () => string,
    private readonly now: () => Date,
  ) {}

  list(actor: Actor): Promise<Order[]> {
    return this.orders.list(orderScope(actor));
  }

  async get(id: string, actor: Actor): Promise<Order> {
    return existingOrder(await this.orders.find(id, orderScope(actor)));
  }

  listNotifications(buyerId: string) {
    return this.notifications.listForBuyer(buyerId);
  }

  checkout(buyerId: string, inputShippingAddress: unknown, inputPromoCode?: unknown): Promise<Order> {
    const shippingAddress = parseShippingAddress(inputShippingAddress);
    const promoCode = parsePromoCode(inputPromoCode);
    return this.transactions.run(async ({ carts, orders, inventory }) => {
      await carts.lock(buyerId);
      const cartItems = await carts.getItems(buyerId);
      requireCartItems(cartItems);
      const items = await inventory.reserve(cartItems);
      const order = placeOrder(this.nextId(), buyerId, items, this.now(), shippingAddress, promoCode);
      await orders.create(order);
      await carts.clear(buyerId);
      return order;
    });
  }

  pay(id: string, buyerId: string, payment: OrderPayment, amount?: unknown, idempotencyKey?: string): Promise<Order> {
    return this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, { buyerId }));
      const previous = order.payments.find(record => record.id === idempotencyKey);
      if (previous) {
        if (previous.method !== payment.method || (amount !== undefined && amount !== previous.amountMinor)) {
          throw new AppError('CONFLICT', 'Idempotency key was already used for a different payment');
        }
        return order;
      }
      if (amount === undefined && (order.status === 'paid' || order.status === 'delivered')
          && order.payments.some(record => record.method === payment.method)) {
        return order;
      }

      const amountMinor = paymentAmountMinor(order, amount);
      const paymentId = idempotencyKey ?? this.nextId();
      const reference = await this.payments.pay({
        orderId: order.id,
        paymentId,
        amountMinor,
        currency: order.currency,
      }, payment);
      const record = {
        id: paymentId, amountMinor, method: payment.method, paymentReference: reference, refundReference: null,
        refundedMinor: 0,
      };
      const updated = recordPayment(order, record);
      await orders.addPayment(order.id, record);
      if (updated.status !== order.status) {
        await orders.saveStatus(updated);
      }
      return updated;
    });
  }

  async cancel(id: string, actor: Actor, inputReason: unknown): Promise<Order> {
    const scope = orderScope(actor);
    let order = await this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, scope));
      if (order.status === 'cancelled' || order.status === 'cancelling') {
        return order;
      }
      if (order.returns.some(record => !record.completed)) {
        throw new AppError('CONFLICT', 'Finish the pending item return before cancelling the order');
      }
      const cancelling = beginCancellation(order, inputReason);
      await orders.saveStatus(cancelling);
      return cancelling;
    });
    while (order.status === 'cancelling') {
      order = await this.continueCancellation(id, scope);
    }
    return order;
  }

  async returnItems(
    id: string, actor: Actor, inputItems: unknown, inputReason: unknown, idempotencyKey?: string,
  ): Promise<OrderReturn> {
    if (actor.role !== 'admin' && actor.role !== 'manager') {
      throw new AppError('FORBIDDEN', 'Insufficient permissions');
    }
    const scope = orderScope(actor);
    const items = parseReturnItems(inputItems);
    const reason = parseReturnReason(inputReason);
    const record = await this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, scope));
      const previous = order.returns.find(entry => entry.id === idempotencyKey);
      const pending = order.returns.find(entry => !entry.completed);
      const existing = previous ?? (idempotencyKey === undefined ? pending : undefined);
      if (existing) {
        if (existing.reason !== reason || existing.items.length !== items.length
            || existing.items.some((item, index) =>
              item.productId !== items[index].productId || item.quantity !== items[index].quantity)) {
          throw new AppError('CONFLICT', 'Return request does not match the existing return');
        }
        return existing;
      }
      if (pending) {
        throw new AppError('CONFLICT', 'Finish the pending item return first');
      }
      const planned = planReturn(order, idempotencyKey ?? this.nextId(), items, reason);
      await orders.createReturn(order.id, planned);
      return planned;
    });

    let result = record;
    while (!result.completed) {
      result = await this.continueItemReturn(id, scope, record.id);
    }
    return result;
  }

  startAssembly(id: string, actor: Actor): Promise<Order> {
    const scope = fulfillmentScope(actor);
    return this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, scope));
      const assembling = markAssemblyStarted(order);
      await orders.saveStatus(assembling);
      return assembling;
    });
  }

  deliver(id: string, actor: Actor): Promise<Order> {
    const scope = fulfillmentScope(actor);
    return this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, scope));
      if (order.status === 'delivered') {
        return order;
      }
      const delivered = markDelivered(order);
      await orders.saveStatus(delivered);
      return delivered;
    });
  }

  private continueCancellation(id: string, scope: OrderScope): Promise<Order> {
    return this.transactions.run(async ({ orders, inventory, notifications }) => {
      const order = existingOrder(await orders.lock(id, scope));
      if (order.status === 'cancelled') {
        return order;
      }
      if (order.status !== 'cancelling' || order.cancellationReason === null) {
        throw new Error('Order is missing its cancellation state');
      }
      const payment = order.payments.find(record => record.refundReference === null);
      if (payment) {
        const amount = payment.amountMinor - payment.refundedMinor;
        const reference = await this.refund(order, payment, amount, order.cancellationReason);
        await orders.saveRefund(order.id, payment.id, amount, reference, order.cancellationReason);
        return order;
      }

      const cancelled = finishCancellation(order);
      const items = unreturnedItems(order);
      if (items.length > 0) {
        await inventory.release(items);
      }
      await orders.saveStatus(cancelled);
      const message = order.payments.length === 0
        ? 'Заказ отменён.'
        : 'Заказ отменён. Платежи возвращены исходными способами.';
      await notifications.sendCancellation(order.buyerId, {
        orderId: order.id,
        message: `${message} Причина отмены — ${order.cancellationReason}`,
        createdAt: this.now(),
      });
      return cancelled;
    });
  }

  private continueItemReturn(id: string, scope: OrderScope, returnId: string): Promise<OrderReturn> {
    return this.transactions.run(async ({ orders, inventory }) => {
      const order = existingOrder(await orders.lock(id, scope));
      const record = order.returns.find(entry => entry.id === returnId);
      if (!record) {
        throw new Error('Order return record is missing');
      }
      if (record.completed) {
        return record;
      }
      const allocation = record.payments.find(entry => entry.refundReference === null);
      if (allocation) {
        const payment = order.payments.find(entry => entry.id === allocation.paymentId);
        if (!payment || allocation.amountMinor > payment.amountMinor - payment.refundedMinor) {
          throw new Error('Return allocation exceeds the available payment balance');
        }
        const reference = await this.refund(order, payment, allocation.amountMinor, record.reason, record.id);
        await orders.saveRefund(order.id, payment.id, allocation.amountMinor, reference, record.reason);
        await orders.saveReturnPayment(order.id, record.id, payment.id, reference);
        return record;
      }
      await inventory.release(record.items);
      await orders.completeReturn(order.id, record.id);
      return { ...record, completed: true };
    });
  }

  private refund(
    order: Order, payment: OrderPaymentRecord, amountMinor: number, reason: string, returnId?: string,
  ): Promise<string> {
    return this.refunds.refund({
      orderId: order.id,
      paymentId: payment.id,
      amountMinor,
      currency: order.currency,
      method: payment.method,
      paymentReference: payment.paymentReference,
      reason,
      returnId,
    });
  }
}
