import { Failure, positive } from '../shared';
import type { Actor } from '../users/api';
import type { PaymentChoice } from '../payments/api';
import type { Orders, UnitOfWork } from './ports';
import { checkout, transition, type Item, type Line } from './domain';

function buyer(actor: Actor) {
  if (actor.role !== 'buyer') throw new Failure('forbidden', 'Требуется покупатель');
  return actor.id;
}

export class Shopping implements Orders {
  constructor(private unit: UnitOfWork) {}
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
  checkout(actor: Actor) {
    const owner = buyer(actor);
    return this.unit.run(async ({ carts, inventory, orders }) => {
      await carts.lock(owner);
      const lines: Line[] = [];
      for (const item of await carts.items(owner)) {
        const { name, price } = await inventory.reserve(item.productId, item.quantity);
        lines.push({ ...item, name, price });
      }
      const order = await orders.insert(checkout(owner, lines));
      await carts.clear(owner);
      return order;
    });
  }
  list(actor: Actor) {
    return this.unit.run(({ orders }) => orders.list(actor.role === 'admin' ? undefined : actor.id));
  }
  pay(actor: Actor, id: string, choice: PaymentChoice) {
    return this.finish(actor, id, { status: 'paid', choice });
  }
  cancel(actor: Actor, id: string) {
    return this.finish(actor, id, { status: 'cancelled' });
  }
  private finish(actor: Actor, id: string, action: { status: 'paid'; choice: PaymentChoice } | { status: 'cancelled' }) {
    const owner = buyer(actor);
    return this.unit.run(async ({ orders, payments, inventory }) => {
      const current = await orders.lock(id, owner);
      if (!current) throw new Failure('missing', 'Заказ не найден');
      const next = transition(current, action.status);
      if (action.status === 'paid') {
        await payments.pay(id, current.total, action.choice);
      } else {
        for (const line of current.items) await inventory.restore(line.productId, line.quantity);
      }
      await orders.update(id, next.status);
      return next;
    });
  }
}
