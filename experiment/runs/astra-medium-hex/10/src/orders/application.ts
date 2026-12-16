import { Currency, Money } from '../shared/money';
import { Inventory } from '../catalog/contracts';
import { OrderPayments, PaymentChoice } from '../payments/contracts';
import { Actor } from '../users/contracts';
import { Failure, uuid } from '../shared/errors';
import { cancellationReason, canStartAssembly, checkoutDiscount, DeliveryAddress, deliveryAddress, Item, Order, OrderDiscount, OrderLine,
  ItemReturn, remainingItems, returnAmount, returnItems, orderAmounts, payableTotal, quantity, Status, subtotal, transition } from './domain';

export type OrderFilter = { buyerId: string } | { region: string | null };
function orderFilter(actor: Actor): OrderFilter {
  return actor.role === 'manager' || actor.role === 'admin' ? { region: actor.region } : { buyerId: actor.id };
}
export interface OrderRepository {
  lockCart(buyer: string): Promise<void>;
  cart(buyer: string): Promise<Item[]>;
  setItem(buyer: string, item: Item): Promise<void>;
  removeItem(buyer: string, product: string): Promise<void>;
  clear(buyer: string): Promise<void>;
  create(buyer: string, lines: OrderLine[], currency: Currency, discount: OrderDiscount, address: DeliveryAddress): Promise<Order>;
  locked(id: string, filter: OrderFilter): Promise<Order | null>;
  markAssemblyStarted(id: string): Promise<void>;
  returnedItems(id: string): Promise<Item[]>;
  previousReturn(id: string, key: string): Promise<ItemReturn | null>;
  saveReturn(id: string, items: Item[], amount: number, reason: string, key?: string): Promise<ItemReturn>;
  setStatus(id: string, status: Status): Promise<void>;
  list(filter: OrderFilter): Promise<Order[]>;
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
  checkout(actor: Actor, addressInput: unknown, promoCode?: unknown) {
    const address = deliveryAddress(addressInput);
    const filter = orderFilter(actor);
    if ('region' in filter && filter.region !== address.region)
      throw new Failure('forbidden', 'Адрес доставки вне региона сотрудника');
    const buyer = actor.id;
    return this.tx.run(async ({ repo, inventory }) => {
      await repo.lockCart(buyer);
      const lines = await inventory.reserve(await repo.cart(buyer));
      const gross = subtotal(lines);
      const discount = checkoutDiscount(gross, promoCode);
      const order = await repo.create(buyer, lines, gross.currency, discount, address);
      await repo.clear(buyer);
      return view(order);
    });
  }
  list(actor: Actor) {
    return this.tx.run(async s => (await s.repo.list(orderFilter(actor))).map(view));
  }
  pay(actor: Actor, id: string, choice: PaymentChoice, installment?: unknown, requestKey?: string) {
    if (installment !== undefined && (typeof installment !== 'number' || !Number.isSafeInteger(installment) || installment <= 0))
      throw new Failure('invalid', 'amountKopecks должен быть положительным целым числом');
    if (requestKey !== undefined && !/^[\x21-\x7e]{1,128}$/.test(requestKey))
      throw new Failure('invalid', 'Некорректный Idempotency-Key');
    return this.tx.run(async ({ repo, payments }) => {
      const order = await repo.locked(uuid(id), orderFilter(actor));
      if (!order || order.buyerId !== actor.id) throw new Failure('missing', 'Заказ не найден');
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
      const order = await repo.locked(uuid(id), orderFilter(actor));
      if (!order) throw new Failure('missing', 'Заказ не найден');
      if (canStartAssembly(order)) await repo.markAssemblyStarted(order.id);
      return view({ ...order, assemblyStarted: true });
    });
  }
  refundItems(actor: Actor, id: string, input: unknown, reasonInput: unknown, key?: string) {
    if (actor.role !== 'manager' && actor.role !== 'admin')
      throw new Failure('forbidden', 'Возврат позиций доступен менеджеру и администратору');
    const items = returnItems(input);
    const reason = reasonInput === undefined ? 'Возврат позиций заказа' : cancellationReason(reasonInput);
    if (key !== undefined && !/^[\x21-\x7e]{1,128}$/.test(key))
      throw new Failure('invalid', 'Некорректный Idempotency-Key');
    return this.tx.run(async ({ repo, inventory, payments }) => {
      const order = await repo.locked(uuid(id), orderFilter(actor));
      if (!order) throw new Failure('missing', 'Заказ не найден');
      const previous = key && await repo.previousReturn(order.id, key);
      if (previous) {
        if (previous.reason !== reason || previous.items.length !== items.length ||
            previous.items.some((p,i) => p.productId !== items[i].productId || p.quantity !== items[i].quantity))
          throw new Failure('conflict', 'Ключ уже использован для другого возврата');
        return { ...previous, currency: order.currency };
      }
      if (order.status === 'cancelled') throw new Failure('conflict', 'Заказ отменён');
      const amount = returnAmount(order, await repo.returnedItems(order.id), items);
      const receipt = await repo.saveReturn(order.id, items, amount, reason, key);
      await payments.refund(order.id, reason, { id: receipt.id, minorUnits: amount });
      await inventory.release(items);
      return { ...receipt, currency: order.currency };
    });
  }
  cancel(actor: Actor, id: string, reasonInput: unknown) {
    if (actor.role === 'support') throw new Failure('forbidden', 'Поддержке недоступна отмена заказов');
    const reason = cancellationReason(reasonInput);
    return this.change(uuid(id), 'cancelled', orderFilter(actor), async (scope, order) => {
      const refunded = await scope.payments.refund(order.id, reason);
      await scope.inventory.release(remainingItems(order, await scope.repo.returnedItems(order.id)));
      await scope.notifications.cancelled(order.buyerId, order.id, refunded, reason);
    });
  }
  deliver(actor: Actor, id: string) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Отметить доставку может только администратор');
    return this.change(uuid(id), 'delivered', orderFilter(actor));
  }
  private change(id: string, target: Exclude<Status, 'pending'>, filter: OrderFilter,
                 effect?: (scope: Scope, order: Order) => Promise<void>) {
    return this.tx.run(async scope => {
      const order = await scope.repo.locked(id, filter);
      if (!order) throw new Failure('missing', 'Заказ не найден');
      if (transition(order, target)) {
        await effect?.(scope, order);
        await scope.repo.setStatus(id, target);
      }
      return view({ ...order, status: target });
    });
  }
}
