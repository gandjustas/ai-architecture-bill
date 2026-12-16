import { Failure, positive } from '../shared';
import type { Item, Order } from './domain';

export type ItemReturn = { items: Item[]; amount: number; reason: string };

export function planReturn(order: Order, request: Item[], reason: string): {
  next: Order; detail: ItemReturn;
} {
  if (order.status === 'cancelled' || order.paidAmount === 0)
    throw new Failure('conflict', 'Нельзя вернуть позиции отменённого или неоплаченного заказа');
  const note = reason.trim();
  if (!note || note.length > 500)
    throw new Failure('invalid', 'Укажите причину возврата от 1 до 500 символов');
  if (!request.length) throw new Failure('invalid', 'Выберите позиции для возврата');
  const quantities = new Map<string, number>();
  for (const item of request) {
    if (quantities.has(item.productId)) throw new Failure('invalid', 'Позиция указана дважды');
    quantities.set(item.productId, positive(item.quantity, 10000));
  }

  // Allocate the exact discounted total to fixed unit ranges in product ID order.
  // Differences of rounded cumulative amounts telescope even across separate calls.
  const subtotal = BigInt(order.subtotal);
  const net = (gross: number) => (BigInt(gross) * BigInt(order.total) + subtotal / 2n) / subtotal;
  let prefix = 0;
  let amount = 0n;
  const returned: Item[] = [];
  const lines = [...order.items].sort((a, b) => a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0);
  const items = lines.map(line => {
    const quantity = quantities.get(line.productId) ?? 0;
    const offset = prefix + line.price * line.returnedQuantity;
    prefix += line.price * line.quantity;
    if (!quantity) return line;
    if (quantity > line.quantity - line.returnedQuantity)
      throw new Failure('conflict', 'Количество превышает остаток позиции для возврата');
    amount += net(offset + line.price * quantity) - net(offset);
    returned.push({ productId: line.productId, quantity });
    return { ...line, returnedQuantity: line.returnedQuantity + quantity };
  });
  if (returned.length !== quantities.size) throw new Failure('invalid', 'Позиция отсутствует в заказе');
  if (amount > BigInt(order.paidAmount - order.refundedAmount))
    throw new Failure('conflict', 'Сумма возврата превышает остаток оплаты');
  return {
    next: { ...order, items, refundedAmount: order.refundedAmount + Number(amount) },
    detail: { items: returned, amount: Number(amount), reason: note }
  };
}
