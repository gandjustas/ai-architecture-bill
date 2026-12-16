import { Failure, positive } from '../shared';
import { planReturn } from './returns';
import type { Actor } from '../users/api';
import type { PaymentChoice } from '../payments/api';
import type { BuyerNotifications, Orders, UnitOfWork, OrderScope } from './ports';
import { checkout, applyPayment, deliverOrder, cancelOrder, startAssembly, type Item, type Line, type DeliveryAddress } from './domain';

function access(actor: Actor): OrderScope {
  if (actor.role === 'buyer') return { buyerId: actor.id };
  if ((actor.role === 'manager' || actor.role === 'admin') && actor.region)
    return { deliveryRegion: actor.region };
  throw new Failure('forbidden', 'Нет доступа к заказам');
}

function buyer(actor: Actor) {
  if (actor.role !== 'buyer') throw new Failure('forbidden', 'Требуется покупатель');
  return actor.id;
}

export class Shopping implements Orders {
  constructor(private unit: UnitOfWork, private notifications: BuyerNotifications) {}
  cart(actor: Actor) {
    return this.unit.run(({ carts }) => carts.items(buyer(actor)));
  }
  change(actor: Actor, item: Item) {
    const owner = buyer(actor);
    return this.unit.run(async ({ carts, inventory }) => {
      await carts.lock(owner);
      if (item.quantity !== 0) await inventory.check(item.productId, positive(item.quantity, 10000));
      await carts.set(owner, item);
    });
  }
  checkout(actor: Actor, destination: DeliveryAddress, promoCode?: string) {
    const owner = buyer(actor);
    return this.unit.run(async ({ carts, inventory, orders }) => {
      await carts.lock(owner);
      const lines: Line[] = [];
      for (const item of await carts.items(owner)) {
        const { name, price, currency } = await inventory.reserve(item.productId, item.quantity);
        lines.push({ ...item, name, price, currency });
      }
      const order = await orders.insert(checkout(owner, lines, destination, promoCode));
      await carts.clear(owner);
      return order;
    });
  }
  list(actor: Actor) {
    const scope = access(actor);
    return this.unit.run(({ orders }) => orders.list(scope));
  }
  pay(actor: Actor, id: string, choice: PaymentChoice, amount?: number) {
    const owner = buyer(actor);
    return this.unit.run(async ({ orders, payments }) => {
      const current = await orders.lock(id, { buyerId: owner });
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const next = applyPayment(current, amount);
      await payments.pay(id, next.paidAmount - current.paidAmount, current.currency, choice);
      await orders.update(next);
      return next;
    });
  }
  deliver(actor: Actor, id: string) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Требуется администратор');
    return this.unit.run(async ({ orders }) => {
      const current = await orders.lock(id, access(actor));
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const next = deliverOrder(current);
      await orders.update(next);
      return next;
    });
  }
  async startAssembly(actor: Actor, id: string) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Требуется администратор');
    return this.unit.run(async ({ orders }) => {
      const current = await orders.lock(id, access(actor));
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const next = startAssembly(current);
      await orders.update(next);
      return next;
    });
  }
  async returnItems(actor: Actor, id: string, items: Item[], reason: string) {
    if (actor.role !== 'admin' && actor.role !== 'manager')
      throw new Failure('forbidden', 'Возврат доступен менеджеру или администратору');
    const scope = access(actor);
    return this.unit.run(async ({ orders, inventory, payments }) => {
      const current = await orders.lock(id, scope);
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const { next, detail } = planReturn(current, items, reason);
      if (detail.amount > 0) await payments.refund(id, detail.reason, detail.amount);
      for (const item of detail.items) await inventory.restore(item.productId, item.quantity);
      await orders.recordReturn(id, actor.id, detail);
      await orders.update(next);
      return { order: next, refund: detail };
    });
  }
  async cancel(actor: Actor, id: string, reason: string) {
    const scope = access(actor);
    const { order, refundedAmount } = await this.unit.run(async ({ orders, payments, inventory }) => {
      const current = await orders.lock(id, scope);
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const next = cancelOrder(current, reason);
      const outstanding = current.paidAmount - current.refundedAmount;
      if (outstanding > 0) await payments.refund(id, next.cancellationReason, outstanding);
      for (const line of current.items) {
        const remaining = line.quantity - line.returnedQuantity;
        if (remaining > 0) await inventory.restore(line.productId, remaining);
      }
      await orders.update(next);
      return { order: next, refundedAmount: outstanding };
    });
    await this.notifications.cancelled(order.buyerId, id, refundedAmount, order.currency, order.cancellationReason);
    return order;
  }
}
