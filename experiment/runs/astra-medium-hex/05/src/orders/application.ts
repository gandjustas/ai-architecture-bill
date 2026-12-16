import { Currency, Money } from '../shared/money';
import { Inventory } from '../catalog/contracts';
import { OrderPayments, PaymentChoice } from '../payments/contracts';
import { Actor } from '../users/contracts';
import { Failure, uuid } from '../shared/errors';
import { Item, Order, OrderLine, payableTotal, quantity, Status, total, transition } from './domain';

export interface OrderRepository {
  lockCart(buyer: string): Promise<void>;
  cart(buyer: string): Promise<Item[]>;
  setItem(buyer: string, item: Item): Promise<void>;
  removeItem(buyer: string, product: string): Promise<void>;
  clear(buyer: string): Promise<void>;
  create(buyer: string, lines: OrderLine[], currency: Currency): Promise<Order>;
  locked(id: string): Promise<Order | null>;
  setStatus(id: string, status: Status): Promise<void>;
  list(buyer?: string): Promise<Order[]>;
}
export interface BuyerNotifications {
  cancelled(buyerId: string, orderId: string, refund: Money | null): Promise<void>;
}
export interface Scope {
  repo: OrderRepository;
  inventory: Inventory;
  payments: OrderPayments;
  notifications: BuyerNotifications;
}
export interface Transactions { run<T>(work: (scope: Scope) => Promise<T>): Promise<T> }
const view = (order: Order) => ({ ...order, totalKopecks: total(order.items).minorUnits });
export class Orders {
  constructor(private tx: Transactions) {}
  cart(buyer: string) { return this.tx.run(s => s.repo.cart(buyer)); }
  setItem(buyer: string, product: string, count: unknown) {
    const item = { productId: uuid(product), quantity: quantity(count) };
    return this.tx.run(async ({ repo, inventory }) => {
      await repo.lockCart(buyer);
      await inventory.ensureExists(item.productId);
      await repo.setItem(buyer, item);
    });
  }
  removeItem(buyer: string, product: string) {
    const id = uuid(product);
    return this.tx.run(async ({ repo }) => {
      await repo.lockCart(buyer);
      await repo.removeItem(buyer, id);
    });
  }
  checkout(buyer: string) {
    return this.tx.run(async ({ repo, inventory }) => {
      await repo.lockCart(buyer);
      const lines = await inventory.reserve(await repo.cart(buyer));
      const amount = total(lines);
      const order = await repo.create(buyer, lines, amount.currency);
      await repo.clear(buyer);
      return view(order);
    });
  }
  list(actor: Actor) {
    const allOrders = actor.role === 'admin' || actor.role === 'manager';
    return this.tx.run(async s => (await s.repo.list(allOrders ? undefined : actor.id)).map(view));
  }
  pay(buyer: string, id: string, choice: PaymentChoice) {
    return this.change(uuid(id), 'paid', buyer, (s, o) => s.payments.pay(o.id, payableTotal(o.items), choice));
  }
  cancel(actor: Actor, id: string) {
    if (actor.role === 'support') throw new Failure('forbidden', 'Поддержке недоступна отмена заказов');
    const buyer = actor.role === 'admin' ? null : actor.id;
    return this.change(uuid(id), 'cancelled', buyer, async (scope, order) => {
      const refunded = order.status === 'paid' ? await scope.payments.refund(order.id) : null;
      await scope.inventory.release(order.items);
      await scope.notifications.cancelled(order.buyerId, order.id, refunded);
    });
  }
  deliver(actor: Actor, id: string) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Отметить доставку может только администратор');
    return this.change(uuid(id), 'delivered', null);
  }
  private change(id: string, target: Exclude<Status, 'pending'>, buyer: string | null,
                 effect?: (scope: Scope, order: Order) => Promise<void>) {
    return this.tx.run(async scope => {
      const order = await scope.repo.locked(id);
      if (!order || (buyer !== null && order.buyerId !== buyer)) throw new Failure('missing', 'Заказ не найден');
      if (transition(order.status, target)) {
        await effect?.(scope, order);
        await scope.repo.setStatus(id, target);
      }
      return view({ ...order, status: target });
    });
  }
}
