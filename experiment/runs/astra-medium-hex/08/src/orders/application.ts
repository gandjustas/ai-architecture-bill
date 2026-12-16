import { Currency, Money } from '../shared/money';
import { Inventory } from '../catalog/contracts';
import { OrderPayments, PaymentChoice } from '../payments/contracts';
import { Actor } from '../users/contracts';
import { Failure, uuid } from '../shared/errors';
import { cancellationReason, canStartAssembly, checkoutDiscount, Item, Order, OrderDiscount, OrderLine,
  orderAmounts, payableTotal, quantity, Status, subtotal, transition } from './domain';

export interface OrderRepository {
  lockCart(buyer: string): Promise<void>;
  cart(buyer: string): Promise<Item[]>;
  setItem(buyer: string, item: Item): Promise<void>;
  removeItem(buyer: string, product: string): Promise<void>;
  clear(buyer: string): Promise<void>;
  create(buyer: string, lines: OrderLine[], currency: Currency, discount: OrderDiscount): Promise<Order>;
  locked(id: string): Promise<Order | null>;
  markAssemblyStarted(id: string): Promise<void>;
  setStatus(id: string, status: Status): Promise<void>;
  list(buyer?: string): Promise<Order[]>;
}
export interface BuyerNotifications {
  cancelled(buyerId: string, orderId: string, refund: Money | null, reason: string): Promise<void>;
}
export interface Scope {
  repo: OrderRepository;
  inventory: Inventory;
  payments: OrderPayments;
  notifications: BuyerNotifications;
}
export interface Transactions { run<T>(work: (scope: Scope) => Promise<T>): Promise<T> }
const view = (order: Order) => ({ ...order, ...orderAmounts(order) });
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
  checkout(buyer: string, promoCode?: unknown) {
    return this.tx.run(async ({ repo, inventory }) => {
      await repo.lockCart(buyer);
      const lines = await inventory.reserve(await repo.cart(buyer));
      const gross = subtotal(lines);
      const discount = checkoutDiscount(gross, promoCode);
      const order = await repo.create(buyer, lines, gross.currency, discount);
      await repo.clear(buyer);
      return view(order);
    });
  }
  list(actor: Actor) {
    const allOrders = actor.role === 'admin' || actor.role === 'manager';
    return this.tx.run(async s => (await s.repo.list(allOrders ? undefined : actor.id)).map(view));
  }
  pay(buyer: string, id: string, choice: PaymentChoice, installment?: unknown, requestKey?: string) {
    if (installment !== undefined && (typeof installment !== 'number' || !Number.isSafeInteger(installment) || installment <= 0))
      throw new Failure('invalid', 'amountKopecks должен быть положительным целым числом');
    if (requestKey !== undefined && !/^[\x21-\x7e]{1,128}$/.test(requestKey))
      throw new Failure('invalid', 'Некорректный Idempotency-Key');
    return this.tx.run(async ({ repo, payments }) => {
      const order = await repo.locked(uuid(id));
      if (!order || order.buyerId !== buyer) throw new Failure('missing', 'Заказ не найден');
      const pending = transition(order, 'paid');
      const total = pending ? payableTotal(order) : { minorUnits: orderAmounts(order).totalKopecks, currency: order.currency };
      const paidKopecks = await payments.pay(order.id, total, choice, installment, requestKey);
      if (pending && paidKopecks === total.minorUnits) {
        await repo.setStatus(order.id, 'paid');
        order.status = 'paid';
      }
      return { ...view(order), paidKopecks, remainingKopecks: total.minorUnits - paidKopecks };
    });
  }
  startAssembly(actor: Actor, id: string) {
    if (actor.role !== 'manager' && actor.role !== 'admin')
      throw new Failure('forbidden', 'Начать сборку может менеджер или администратор');
    return this.tx.run(async ({ repo }) => {
      const order = await repo.locked(uuid(id));
      if (!order) throw new Failure('missing', 'Заказ не найден');
      if (canStartAssembly(order)) await repo.markAssemblyStarted(order.id);
      return view({ ...order, assemblyStarted: true });
    });
  }
  cancel(actor: Actor, id: string, reasonInput: unknown) {
    if (actor.role === 'support') throw new Failure('forbidden', 'Поддержке недоступна отмена заказов');
    const reason = cancellationReason(reasonInput);
    const buyer = actor.role === 'admin' ? null : actor.id;
    return this.change(uuid(id), 'cancelled', buyer, async (scope, order) => {
      const refunded = await scope.payments.refund(order.id, reason);
      await scope.inventory.release(order.items);
      await scope.notifications.cancelled(order.buyerId, order.id, refunded, reason);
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
      if (transition(order, target)) {
        await effect?.(scope, order);
        await scope.repo.setStatus(id, target);
      }
      return view({ ...order, status: target });
    });
  }
}
