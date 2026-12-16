import { Failure, positive, currency, type Currency } from '../shared';

export type Item = { productId: string; quantity: number };
export type Line = Item & { name: string; price: number; currency: Currency };
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type Draft = { buyerId: string; items: Line[]; total: number; currency: Currency; status: Status };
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
  return { buyerId, items, total, currency: orderCurrency, status: 'pending' };
}

const minimumPayment: Readonly<Record<Currency, number>> = {
  RUB: 10000,
  USD: 200,
  EUR: 200
};

export function transition(order: Order, status: Exclude<Status, 'pending'>): Order {
  const allowed: Record<Status, Status[]> = {
    pending: ['paid', 'cancelled'],
    paid: ['delivered', 'cancelled'],
    delivered: [],
    cancelled: []
  };
  if (!allowed[order.status].includes(status))
    throw new Failure('conflict', 'Переход из ' + order.status + ' в ' + status + ' запрещён');
  if (status === 'paid' && order.total < minimumPayment[order.currency])
    throw new Failure('conflict', 'Минимальная сумма оплаты — ' + minimumPayment[order.currency] / 100 + ' ' + order.currency);
  return { ...order, status };
}
