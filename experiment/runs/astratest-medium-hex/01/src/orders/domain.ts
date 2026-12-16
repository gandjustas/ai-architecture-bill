import { Failure } from '../shared/domain'
export interface CartItem { productId: string; quantity: number }
export interface OrderItem extends CartItem { name: string; priceKopecks: number }
export type Status = 'pending' | 'paid' | 'cancelled'
export interface Order { id: string; userId: string; status: Status; items: OrderItem[]; totalKopecks: number }
export function total(items: OrderItem[]) {
  const amount = items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0)
  if (!Number.isSafeInteger(amount)) throw new Failure('invalid','Order total too large')
  return amount
}
export function requirePending(order: Order) {
  if (order.status !== 'pending') throw new Failure('conflict','Order must be pending')
}
