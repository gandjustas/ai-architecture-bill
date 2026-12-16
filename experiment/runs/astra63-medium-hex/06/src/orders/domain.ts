import { Failure, positive, currency, type Currency } from '../shared';

export type Item = { productId: string; quantity: number };
export type Line = Item & { name: string; price: number; currency: Currency };
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type Draft = {
  buyerId: string; items: Line[]; total: number; currency: Currency; status: Status;
  assemblyStarted: boolean; cancellationReason: string | null;
};
export type Order = Draft & { id: string; createdAt: Date };

export function checkout(buyerId: string, items: Line[]): Draft {
  if (!items.length) throw new Failure('conflict', 'Корзина пуста');
  const orderCurrency = currency(items[0].currency);
  let total = 0;
  for (const line of items) {
    if (line.currency !== orderCurrency)
      throw new Failure('conflict', 'Все товары в заказе должны быть в одной валюте');
    total += positive(line.price) * positive(line.quantity, 10000);
    if (!Number.isSafeInteger(total)) throw new Failure('invalid', 'Слишком большая сумма заказа');
  }
  return { buyerId, items, total, currency: orderCurrency, status: 'pending',
    assemblyStarted: false, cancellationReason: null };
}

export function startAssembly(order: Order): Order {
  if (order.assemblyStarted || (order.status !== 'pending' && order.status !== 'paid'))
    throw new Failure('conflict', 'Нельзя начать сборку этого заказа');
  return { ...order, assemblyStarted: true };
}

export function cancelOrder(order: Order, reason: string): Order & { cancellationReason: string } {
  if (order.assemblyStarted)
    throw new Failure('conflict', 'Сборка уже началась, отмена невозможна');
  if (order.status !== 'pending' && order.status !== 'paid')
    throw new Failure('conflict', 'Заказ уже доставлен или отменён');
  const detail = reason.trim();
  if (!detail || detail.length > 500)
    throw new Failure('invalid', 'Укажите причину отмены от 1 до 500 символов');
  return { ...order, status: 'cancelled', cancellationReason: detail };
}

const minimumPayment: Readonly<Record<Currency, number>> = {
  RUB: 10000,
  USD: 200,
  EUR: 200
};

export function transition(order: Order, status: 'paid' | 'delivered'): Order {
  const allowed: Record<Status, Status[]> = {
    pending: ['paid'],
    paid: ['delivered'],
    delivered: [],
    cancelled: []
  };
  if (!allowed[order.status].includes(status))
    throw new Failure('conflict', 'Переход из ' + order.status + ' в ' + status + ' запрещён');
  if (status === 'paid' && order.total < minimumPayment[order.currency])
    throw new Failure('conflict', 'Минимальная сумма оплаты — ' + minimumPayment[order.currency] / 100 + ' ' + order.currency);
  return { ...order, status };
}
