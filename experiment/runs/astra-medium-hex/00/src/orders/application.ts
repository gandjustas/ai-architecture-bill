import { Inventory } from '../catalog/contracts';
import { CardPayments } from '../payments/contracts';
import { Actor } from '../users/contracts';
import { Failure, uuid } from '../shared/errors';
import { Item, Order, OrderLine, quantity, Status, total, transition } from './domain';

export interface OrderRepository {
  lockCart(buyer: string): Promise<void>;
  cart(buyer: string): Promise<Item[]>;
  setItem(buyer: string, item: Item): Promise<void>;
  removeItem(buyer: string, product: string): Promise<void>;
  clear(buyer: string): Promise<void>;
  create(buyer: string, lines: OrderLine[]): Promise<Order>;
  locked(id: string): Promise<Order | null>;
  setStatus(id: string, status: Status): Promise<void>;
  list(buyer?: string): Promise<Order[]>;
}
export interface Scope { repo: OrderRepository; inventory: Inventory; payments: CardPayments }
export interface Transactions { run<T>(work: (scope: Scope) => Promise<T>): Promise<T> }
const view = (order: Order) => ({ ...order, totalKopecks: total(order.items) });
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
      total(lines);
      const order = await repo.create(buyer, lines);
      await repo.clear(buyer);
      return view(order);
    });
  }
  list(actor: Actor) {
    return this.tx.run(async s => (await s.repo.list(actor.role === 'admin' ? undefined : actor.id)).map(view));
  }
  pay(buyer: string, id: string, token: unknown) {
    if (typeof token !== 'string' || !token || token.length > 128)
      throw new Failure('invalid', 'Требуется токен карты');
    return this.change(buyer, uuid(id), 'paid', (s, o) => s.payments.pay(o.id, total(o.items), token));
  }
  cancel(buyer: string, id: string) {
    return this.change(buyer, uuid(id), 'cancelled', (s, o) => s.inventory.release(o.items));
  }
  private change(buyer: string, id: string, target: 'paid' | 'cancelled',
                 effect: (scope: Scope, order: Order) => Promise<void>) {
    return this.tx.run(async scope => {
      const order = await scope.repo.locked(id);
      if (!order || order.buyerId !== buyer) throw new Failure('missing', 'Заказ не найден');
      if (transition(order.status, target)) {
        await effect(scope, order);
        await scope.repo.setStatus(id, target);
      }
      return view({ ...order, status: target });
    });
  }
}
