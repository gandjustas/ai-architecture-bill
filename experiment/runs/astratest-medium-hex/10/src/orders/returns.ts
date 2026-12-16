import { Failure, identifier, integer } from '../shared/domain'
import type { CartItem, Order } from './domain'

export function priceReturn(order: Order, input: unknown) {
  if (order.status === 'cancelled') throw new Failure('conflict','Order is cancelled')
  if (!Array.isArray(input) || !input.length) throw new Failure('invalid','Return items are required')
  const requested = new Map<string, number>()
  for (const entry of input) {
    const id = identifier(entry?.productId)
    if (requested.has(id)) throw new Failure('invalid','Duplicate return item')
    requested.set(id, integer(entry?.quantity, 'quantity', 1))
  }
  const gross = BigInt(order.totalKopecks + order.discountKopecks)
  // Cumulative rounded values partition the original total exactly, even across separate returns.
  const net = (value: bigint) => gross ? value * BigInt(order.totalKopecks) / gross : 0n
  let prefix = 0n
  let amount = 0n
  const returned: CartItem[] = []
  const items = order.items.map(item => {
    const start = prefix
    const price = BigInt(item.priceKopecks)
    prefix += price * BigInt(item.quantity)
    const quantity = requested.get(item.productId)
    if (quantity === undefined) return item
    requested.delete(item.productId)
    const previous = item.returnedQuantity ?? 0
    const count = previous + quantity
    if (count > item.quantity) throw new Failure('conflict','Return exceeds remaining quantity')
    amount += net(start + price * BigInt(count)) - net(start + price * BigInt(previous))
    returned.push({productId:item.productId, quantity})
    return {...item, returnedQuantity:count}
  })
  if (requested.size) throw new Failure('invalid','Product does not belong to this order')
  if (amount > BigInt(order.paidKopecks)) throw new Failure('conflict','Return exceeds amount paid')
  return {items, returned, amountKopecks:Number(amount)}
}
