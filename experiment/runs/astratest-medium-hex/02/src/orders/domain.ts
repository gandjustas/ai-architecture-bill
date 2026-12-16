import { Failure } from '../shared/domain'
export interface CartItem { productId: string; quantity: number }
export interface OrderItem extends CartItem { name: string; priceKopecks: number }
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled'
export interface Order { id: string; userId: string; status: Status; items: OrderItem[]; totalKopecks: number }
export function total(items: OrderItem[]) {
  const amount = items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0)
  if (!Number.isSafeInteger(amount)) throw new Failure('invalid','Order total too large')
  return amount
}
export function requireTransition(order: Order, next: Exclude<Status, 'pending'>) {
  const allowed: Record<typeof next, Status[]> = {
    paid: ['pending'], delivered: ['paid'], cancelled: ['pending', 'paid']
  }
  if (!allowed[next].includes(order.status))
    throw new Failure('conflict', 'Cannot change order from ' + order.status + ' to ' + next)
}
