import type { PaymentSelection } from '../payments/contract';
import { AppError } from '../shared/errors';
import { changeStatus, orderTotal, validateQuantity, type Order, type OrderItem } from './domain';
import type { InventoryPort, OrdersRepository, OrderUnitOfWork } from './ports';

type Actor = { id: string; role: 'customer' | 'admin' };

export class Orders {
  constructor(
    private readonly repository: OrdersRepository,
    private readonly inventory: InventoryPort,
    private readonly unitOfWork: OrderUnitOfWork,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  async cart(actor: Actor) {
    this.requireCustomer(actor);
    const items = await this.repository.listCart(actor.id);
    const products = await this.inventory.products(items.map(item => item.productId));
    const byId = new Map(products.map(product => [product.id, product]));
    return items.map(({ productId, quantity }) => {
      const product = byId.get(productId);
      if (!product) throw new Error(`Product ${productId} in cart is missing from inventory`);
      return { product, quantity };
    });
  }

  async setQuantity(actor: Actor, productId: string, quantity: number): Promise<void> {
    this.requireCustomer(actor);
    validateQuantity(quantity);
    await this.unitOfWork.run(async ({ orders, inventory }) => {
      await orders.lockCart(actor.id);
      if (quantity > 0 && !(await inventory.product(productId))) {
        throw new AppError('NOT_FOUND', 'Product not found');
      }
      await orders.setCartItem(actor.id, productId, quantity);
    });
  }

  async checkout(actor: Actor): Promise<Order> {
    this.requireCustomer(actor);
    return this.unitOfWork.run(async ({ orders, inventory }) => {
      await orders.lockCart(actor.id);
      const cart = await orders.listCart(actor.id);
      if (cart.length === 0) throw new AppError('EMPTY_CART', 'Cart is empty');

      const items: OrderItem[] = [];
      for (const { productId, quantity } of cart) {
        const product = await inventory.reserve(productId, quantity);
        items.push({ productId, quantity, name: product.name, unitPriceKopecks: product.priceKopecks });
      }

      const order: Order = {
        id: this.newId(),
        customerId: actor.id,
        status: 'pending_payment',
        items,
        totalKopecks: orderTotal(items),
        createdAt: this.now(),
      };
      await orders.insert(order);
      await orders.clearCart(actor.id);
      return order;
    });
  }

  list(actor: Actor): Promise<Order[]> {
    return this.repository.list(actor.role === 'admin' ? undefined : actor.id);
  }

  get(actor: Actor, id: string): Promise<Order> {
    return this.findVisible(this.repository, actor, id, false);
  }

  async pay(actor: Actor, id: string, selection: PaymentSelection): Promise<Order> {
    this.requireCustomer(actor);
    return this.unitOfWork.run(async ({ orders, payments }) => {
      const order = changeStatus(await this.findVisible(orders, actor, id, true), 'paid');
      await payments.charge({ ...selection, orderId: order.id, amountKopecks: order.totalKopecks });
      await orders.setStatus(id, order.status);
      return order;
    });
  }

  async cancel(actor: Actor, id: string): Promise<Order> {
    this.requireCustomer(actor);
    return this.unitOfWork.run(async ({ orders, inventory, payments, notifications }) => {
      const current = await this.findVisible(orders, actor, id, true);
      const order = changeStatus(current, 'cancelled');
      const refunded = current.status === 'paid';
      if (refunded) await payments.refund(order.id);
      for (const item of order.items) {
        await inventory.release(item.productId, item.quantity);
      }
      await orders.setStatus(id, order.status);
      await notifications.sendCancellation({ orderId: order.id, customerId: order.customerId, refunded });
      return order;
    });
  }

  async deliver(actor: Actor, id: string): Promise<Order> {
    if (actor.role !== 'admin') throw new AppError('FORBIDDEN', 'Admin role required');
    return this.unitOfWork.run(async ({ orders }) => {
      const order = changeStatus(await this.findVisible(orders, actor, id, true), 'delivered');
      await orders.setStatus(id, order.status);
      return order;
    });
  }

  private requireCustomer(actor: Actor): void {
    if (actor.role !== 'customer') throw new AppError('FORBIDDEN', 'Customer role required');
  }

  private async findVisible(repository: OrdersRepository, actor: Actor, id: string, lock: boolean) {
    const order = await repository.find(id, lock);
    if (!order || (actor.role === 'customer' && order.customerId !== actor.id)) {
      throw new AppError('NOT_FOUND', 'Order not found');
    }
    return order;
  }
}
