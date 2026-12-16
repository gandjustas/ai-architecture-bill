import { AppError } from '../../../shared/errors.js';
import { integerInRange, MAX_QUANTITY } from '../../../shared/values.js';
import {
  cancelOrder, markDelivered, markPaid, placeOrder,
  requireCancellableOrder, requireCartItems, requirePendingOrder,
} from '../domain/order.js';
import type { Order } from '../domain/order.js';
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

  list(scope: OrderScope): Promise<Order[]> {
    return this.orders.list(scope);
  }

  async get(id: string, scope: OrderScope): Promise<Order> {
    return existingOrder(await this.orders.find(id, scope));
  }

  listNotifications(buyerId: string) {
    return this.notifications.listForBuyer(buyerId);
  }

  checkout(buyerId: string): Promise<Order> {
    return this.transactions.run(async ({ carts, orders, inventory }) => {
      await carts.lock(buyerId);
      const cartItems = await carts.getItems(buyerId);
      requireCartItems(cartItems);
      const items = await inventory.reserve(cartItems);
      const order = placeOrder(this.nextId(), buyerId, items, this.now());
      await orders.create(order);
      await carts.clear(buyerId);
      return order;
    });
  }

  pay(id: string, buyerId: string, payment: OrderPayment): Promise<Order> {
    return this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, { buyerId }));
      if (order.status === 'paid' || order.status === 'delivered') {
        if (order.paymentMethod !== payment.method) {
          throw new AppError('CONFLICT', 'Order was already paid using a different method');
        }
        return order;
      }
      requirePendingOrder(order);
      const reference = await this.payments.pay({
        orderId: order.id,
        amountMinor: order.totalMinor,
        currency: order.currency,
      }, payment);
      const paid = markPaid(order, payment.method, reference);
      await orders.saveStatus(paid);
      return paid;
    });
  }

  cancel(id: string, buyerId: string): Promise<Order> {
    return this.transactions.run(async ({ orders, inventory, notifications }) => {
      const order = existingOrder(await orders.lock(id, { buyerId }));
      if (order.status === 'cancelled') {
        return order;
      }
      requireCancellableOrder(order);
      await inventory.release(order.items);
      const refundReference = order.status === 'paid' ? await this.refund(order) : null;
      const cancelled = cancelOrder(order, refundReference);
      await orders.saveStatus(cancelled);
      await notifications.sendCancellation(order.buyerId, {
        orderId: order.id,
        message: refundReference === null
          ? 'Заказ отменён.'
          : 'Заказ отменён. Оплата возвращена исходным способом.',
        createdAt: this.now(),
      });
      return cancelled;
    });
  }

  deliver(id: string): Promise<Order> {
    return this.transactions.run(async ({ orders }) => {
      const order = existingOrder(await orders.lock(id, { all: true }));
      if (order.status === 'delivered') {
        return order;
      }
      const delivered = markDelivered(order);
      await orders.saveStatus(delivered);
      return delivered;
    });
  }

  private refund(order: Order): Promise<string> {
    if (order.paymentMethod === null || order.paymentReference === null) {
      throw new Error('Paid order is missing its original payment details');
    }
    return this.refunds.refund({
      orderId: order.id,
      amountMinor: order.totalMinor,
      currency: order.currency,
      method: order.paymentMethod,
      paymentReference: order.paymentReference,
    });
  }
}
