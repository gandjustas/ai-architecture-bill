import { Failure } from '../shared/domain'
import type { Currency } from '../shared/money'
export interface CartItem { productId: string; quantity: number }
export interface OrderItem extends CartItem { name: string; priceKopecks: number; returnedQuantity?: number }
export type Status = 'pending' | 'paid' | 'delivered' | 'cancelled'
export interface OrderPrice { totalKopecks: number; discountKopecks: number; currency: Currency; promoCode: string | null }
export interface DeliveryAddress { region: string; line: string }
export interface Order extends OrderPrice { deliveryAddress: DeliveryAddress | null; deliveryRegion: string | null; id: string; userId: string; status: Status; paidKopecks: number; returnedKopecks: number; assemblyStarted: boolean; items: OrderItem[] }
export interface PricedItem extends OrderItem { currency: Currency }
export function total(items: PricedItem[], promoCode?: string): OrderPrice {
  if (!items.length) throw new Failure('conflict','Cart is empty')
  const currency = items[0].currency
  if (items.some(item => item.currency !== currency)) throw new Failure('conflict','Order items must share one currency')
  const amount = items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0)
  if (!Number.isSafeInteger(amount)) throw new Failure('invalid','Order total too large')
  const volumePercent = currency === 'RUB' && amount > 500_000 ? 10 : 0
  const promoPercent = promoCode === 'SALE20' ? 20 : 0
  const percent = Math.min(50, Math.max(volumePercent, promoPercent))
  const discountKopecks = Number(BigInt(amount) * BigInt(percent) / 100n)
  return {totalKopecks: amount - discountKopecks, discountKopecks, currency, promoCode: promoPercent ? 'SALE20' : null}
}
const minimumPaymentMinorUnits: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 }

export function installment(order: Order, requested: unknown): number {
  requireTransition(order, 'paid')
  const remaining = order.totalKopecks - order.returnedKopecks - order.paidKopecks
  const amount = requested === undefined ? remaining : requested
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
    throw new Failure('invalid', 'amountKopecks must be a positive integer')
  if (amount > remaining) throw new Failure('conflict', 'Payment exceeds the outstanding balance')
  return amount
}

export function requireTransition(order: Order, next: Exclude<Status, 'pending'>) {
  if (next === 'cancelled' && order.assemblyStarted)
    throw new Failure('conflict', 'Cannot cancel after assembly has started')
  const allowed: Record<typeof next, Status[]> = {
    paid: ['pending'], delivered: ['paid'], cancelled: ['pending', 'paid']
  }
  if (!allowed[next].includes(order.status))
    throw new Failure('conflict', 'Cannot change order from ' + order.status + ' to ' + next)
  const minimum = minimumPaymentMinorUnits[order.currency]
  if (next === 'paid' && order.totalKopecks < minimum)
    throw new Failure('conflict', 'Minimum order total for payment is ' + minimum / 100 + ' ' + order.currency)
}

export function requireOpenForAssembly(order: Order) {
  if (order.status !== 'pending' && order.status !== 'paid')
    throw new Failure('conflict', 'Cannot start assembly for a ' + order.status + ' order')
}
