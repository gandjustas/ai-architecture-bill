import type { PaymentSelection } from '../payments/contract';
import type { Currency } from '../shared/currency';
import { AppError } from '../shared/errors';
import type { User } from '../users/contract';
import {
  applyPayment, calculateOrderPricing, changeStatus, parsePromoCode, startAssembly, validateDeliveryAddress,
  validateQuantity, type CartItem, type DeliveryAddress, type Order, type OrderItem,
} from './domain';
import type { InventoryPort, OrderScope, OrdersRepository, OrderUnitOfWork } from './ports';
import { planItemReturn, type OrderReturn } from './returns';

type Actor = Pick<User, 'id' | 'role' | 'region'>;

function orderScope(actor: Actor): OrderScope {
  switch (actor.role) {
    case 'customer':
      return { customerId: actor.id };
    case 'admin':
    case 'manager':
      if (actor.region === null) throw new AppError('FORBIDDEN', 'A region must be assigned to this account');
      return { region: actor.region };
    default:
      throw new AppError('FORBIDDEN', 'Order access is not allowed for this role');
  }
}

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

  async checkout(actor: Actor, address: DeliveryAddress, rawPromoCode?: string): Promise<Order> {
    this.requireCustomer(actor);
    const promoCode = parsePromoCode(rawPromoCode);
    const deliveryAddress = validateDeliveryAddress(address);
    return this.unitOfWork.run(async ({ orders, inventory }) => {
      await orders.lockCart(actor.id);
      const cart = await orders.listCart(actor.id);
      let currency: Currency | undefined;
      const items: OrderItem[] = [];
      for (const { productId, quantity } of cart) {
        const product = await inventory.reserve(productId, quantity);
        currency ??= product.currency;
        if (product.currency !== currency) {
          throw new AppError('MIXED_CURRENCIES', 'All items in an order must have the same currency');
        }
        items.push({ productId, quantity, name: product.name, unitPriceMinorUnits: product.priceMinorUnits, returnedQuantity: 0 });
      }
      if (!currency) throw new AppError('EMPTY_CART', 'Cart is empty');

      const order: Order = {
        id: this.newId(),
        customerId: actor.id,
        status: 'pending_payment',
        assemblyStarted: false,
        deliveryAddress,
        items,
        ...calculateOrderPricing(items, currency, promoCode),
        paidMinorUnits: 0,
        returnedMinorUnits: 0,
        promoCode,
        currency,
        createdAt: this.now(),
      };
      await orders.insert(order);
      await orders.clearCart(actor.id);
      return order;
    });
  }

  async refundItems(actor: Actor, id: string, items: CartItem[], reason: string) {
    if (actor.role !== 'manager' && actor.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'Manager or admin role required');
    }
    reason = reason.trim();
    if (!reason) throw new AppError('INVALID_INPUT', 'Return reason must not be blank');

    return this.unitOfWork.run(async ({ orders, inventory, payments }) => {
      const current = await this.findVisible(orders, actor, id, true);
      const { order, returned, amountMinorUnits } = planItemReturn(current, items);
      const refund: OrderReturn = {
        id: this.newId(), orderId: order.id, items: returned, amountMinorUnits, reason, createdAt: this.now(),
      };
      if (amountMinorUnits > 0) {
        await payments.refund({ refundId: refund.id, orderId: order.id, amountMinorUnits, reason });
      }
      for (const item of returned) {
        await inventory.release(item.productId, item.quantity);
      }
      await orders.insertReturn(refund);
      await orders.updateStatus(order);
      return { order, refund };
    });
  }

  async list(actor: Actor): Promise<Order[]> {
    return this.repository.list(orderScope(actor));
  }

  listIdsByRegion(region: string): Promise<string[]> {
    return this.repository.listIdsByRegion(region);
  }

  get(actor: Actor, id: string): Promise<Order> {
    return this.findVisible(this.repository, actor, id, false);
  }

  async pay(actor: Actor, id: string, selection: PaymentSelection, requestedAmount?: number): Promise<Order> {
    this.requireCustomer(actor);
    return this.unitOfWork.run(async ({ orders, payments }) => {
      const current = await this.findVisible(orders, actor, id, true);
      const { order, amountMinorUnits } = applyPayment(current, requestedAmount);
      await payments.charge({
        ...selection,
        paymentId: this.newId(),
        orderId: order.id,
        amountMinorUnits,
        currency: order.currency,
      });
      await orders.updateStatus(order);
      return order;
    });
  }

  async cancel(actor: Actor, id: string, reason: string): Promise<Order> {
    reason = reason.trim();
    if (!reason) throw new AppError('INVALID_INPUT', 'Cancellation reason must not be blank');

    return this.unitOfWork.run(async ({ orders, inventory, payments, notifications }) => {
      const current = await this.findVisible(orders, actor, id, true);
      const order = changeStatus(current, 'cancelled');
      const refunded = current.paidMinorUnits > 0;
      if (refunded) {
        await payments.refund({ refundId: this.newId(), orderId: order.id, amountMinorUnits: current.paidMinorUnits, reason });
      }
      for (const item of order.items) {
        const remainingQuantity = item.quantity - item.returnedQuantity;
        if (remainingQuantity > 0) await inventory.release(item.productId, remainingQuantity);
      }
      await orders.updateStatus(order);
      await notifications.sendCancellation({ orderId: order.id, customerId: order.customerId, refunded, reason });
      return order;
    });
  }

  async startAssembly(actor: Actor, id: string): Promise<Order> {
    if (actor.role !== 'admin') throw new AppError('FORBIDDEN', 'Admin role required');
    return this.unitOfWork.run(async ({ orders }) => {
      const current = await this.findVisible(orders, actor, id, true);
      const order = startAssembly(current);
      if (!current.assemblyStarted) await orders.markAssemblyStarted(id);
      return order;
    });
  }

  async deliver(actor: Actor, id: string): Promise<Order> {
    if (actor.role !== 'admin') throw new AppError('FORBIDDEN', 'Admin role required');
    return this.unitOfWork.run(async ({ orders }) => {
      const order = changeStatus(await this.findVisible(orders, actor, id, true), 'delivered');
      await orders.updateStatus(order);
      return order;
    });
  }

  private requireCustomer(actor: Actor): void {
    if (actor.role !== 'customer') throw new AppError('FORBIDDEN', 'Customer role required');
  }

  private async findVisible(repository: OrdersRepository, actor: Actor, id: string, lock: boolean) {
    const order = await repository.find(id, orderScope(actor), lock);
    if (!order) throw new AppError('NOT_FOUND', 'Order not found');
    return order;
  }
}
