import { Failure } from '../shared/domain'
import type { Currency, Money } from '../shared/money'
export interface CartItem { productId: string; quantity: number }
export interface OrderItem extends CartItem { name: string; priceKopecks: number }
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled'
export interface Order { id: string; userId: string; status: Status; items: OrderItem[]; totalKopecks: number; currency: Currency }
export interface PricedItem extends OrderItem { currency: Currency }
export function total(items: PricedItem[]): Money {
  if (!items.length) throw new Failure('conflict','Cart is empty')
  const currency = items[0].currency
  if (items.some(item => item.currency !== currency)) throw new Failure('conflict','Order items must share one currency')
  const amount = items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0)
  if (!Number.isSafeInteger(amount)) throw new Failure('invalid','Order total too large')
  return {minorUnits: amount, currency}
}
export function requireTransition(order: Order, next: Exclude<Status, 'pending'>) {
  const allowed: Record<typeof next, Status[]> = {
    paid: ['pending'], delivered: ['paid'], cancelled: ['pending', 'paid']
  }
  if (!allowed[next].includes(order.status))
    throw new Failure('conflict', 'Cannot change order from ' + order.status + ' to ' + next)
}
