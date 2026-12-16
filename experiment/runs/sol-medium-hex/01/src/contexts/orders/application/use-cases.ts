import { AppError } from '../../../shared/errors.js';
import { integerInRange, MAX_QUANTITY } from '../../../shared/values.js';
import { cancelOrder, markPaid, placeOrder, requireCartItems, requirePendingOrder } from '../domain/order.js';
import type { Order } from '../domain/order.js';
import type {
  CartCatalog, CartReader, OrderPayment, OrderPayments, OrderReader, OrderScope, OrderUnitOfWork,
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
    private readonly nextId: () => string,
    private readonly now: () => Date,
  ) {}

  list(scope: OrderScope): Promise<Order[]> {
    return this.orders.list(scope);
  }

  async get(id: string, scope: OrderScope): Promise<Order> {
    return existingOrder(await this.orders.find(id, scope));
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
      const order = existingOrder(await orders.lock(id, buyerId));
      if (order.status === 'paid') {
        if (order.paymentMethod !== payment.method) {
          throw new AppError('CONFLICT', 'Order was already paid using a different method');
        }
        return order;
      }
      requirePendingOrder(order);
      const reference = await this.payments.pay({
        orderId: order.id,
        amountKopecks: order.totalKopecks,
      }, payment);
      const paid = markPaid(order, payment.method, reference);
      await orders.saveStatus(paid);
      return paid;
    });
  }

  cancel(id: string, buyerId: string): Promise<Order> {
    return this.transactions.run(async ({ orders, inventory }) => {
      const order = existingOrder(await orders.lock(id, buyerId));
      if (order.status === 'cancelled') {
        return order;
      }
      const cancelled = cancelOrder(order);
      await inventory.release(order.items);
      await orders.saveStatus(cancelled);
      return cancelled;
    });
  }
}
