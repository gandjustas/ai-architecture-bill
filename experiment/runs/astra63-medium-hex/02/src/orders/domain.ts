import { Failure, positive } from '../shared';

export type Item = { productId: string; quantity: number };
export type Line = Item & { name: string; price: number };
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type Draft = { buyerId: string; items: Line[]; total: number; status: Status };
export type Order = Draft & { id: string; createdAt: Date };

export function checkout(buyerId: string, items: Line[]): Draft {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  let total = 0;
  for (const line of items) {
    total += positive(line.price) * positive(line.quantity, 10000);
    if (!Number.isSafeInteger(total)) throw new Failure('invalid', 'Слишком большая сумма заказа');
  }
  return { buyerId, items, total, status: 'pending' };
}

export function transition(order: Order, status: Exclude<Status, 'pending'>): Order {
  const allowed: Record<Status, Status[]> = {
    pending: ['paid', 'cancelled'],
    paid: ['delivered', 'cancelled'],
    delivered: [],
    cancelled: []
  };
  if (!allowed[order.status].includes(status))
    throw new Failure('conflict', 'Переход из ' + order.status + ' в ' + status + ' запрещён');
  return { ...order, status };
}
