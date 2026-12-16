import type { Inventory } from '../catalog/application'
import type { OrderPayment, PaymentChoice } from '../payments/application'
import type { Actor } from '../users/application'
import { Failure, identifier, integer, regionName, stringField } from '../shared/domain'
import { CartItem, DeliveryAddress, Order, OrderItem, OrderPrice, PricedItem, Status, installment, requireOpenForAssembly, requireTransition, total } from './domain'
import type { Money } from '../shared/money'
import { priceReturn } from './returns'

export type OrderScope = { userId: string } | { region: string | null }

function orderScope(actor: Actor): OrderScope {
  return actor.role === 'manager' || actor.role === 'admin' ? {region: actor.region} : {userId: actor.id}
}

export interface OrderRepository {
  lockCart(userId: string): Promise<void>
  cart(userId: string): Promise<CartItem[]>
  setQuantity(userId: string, productId: string, quantity: number): Promise<void>
  clear(userId: string): Promise<void>
  create(userId: string, items: OrderItem[], price: OrderPrice, address: DeliveryAddress): Promise<Order>
  lockOrder(id: string, scope: OrderScope): Promise<Order | undefined>
  setBalance(id: string, status: Status, paidKopecks: number): Promise<void>
  saveReturn(orderId: string, items: OrderItem[], returned: CartItem[], amount: number, reason: string): Promise<string>
  startAssembly(id: string): Promise<void>
  list(scope: OrderScope): Promise<Order[]>
}
export interface BuyerNotifications {
  cancelled(userId: string, orderId: string, refund: Money | null, reason: string): Promise<void>
}
export interface OrderServices {
  inventory: Inventory
  payments: OrderPayment
  notifications: BuyerNotifications
}
export interface OrderWork {
  run<T>(work: (repo: OrderRepository, services: OrderServices) => Promise<T>): Promise<T>
}
export class Orders {
  constructor(private work: OrderWork) {}
  cart(actor: Actor) { return this.work.run(repo => repo.cart(actor.id)) }
  setQuantity(actor: Actor, product: unknown, count: unknown) {
    const id = identifier(product)
    const quantity = integer(count, 'quantity')
    return this.work.run(async (repo, {inventory}) => {
      await repo.lockCart(actor.id)
      if (!await inventory.exists(id)) throw new Failure('missing','Product not found')
      await repo.setQuantity(actor.id, id, quantity)
    })
  }
  checkout(actor: Actor, rawAddress: unknown, rawPromoCode?: unknown) {
    if (!rawAddress || typeof rawAddress !== 'object' || !('region' in rawAddress) || !('line' in rawAddress))
      throw new Failure('invalid','deliveryAddress must contain region and line')
    const address = {region: regionName(rawAddress.region), line: stringField(rawAddress.line, 'deliveryAddress.line', 512).trim()}
    const scope = orderScope(actor)
    if ('region' in scope && scope.region !== address.region)
      throw new Failure('forbidden','Delivery address is outside your region')
    const promoCode = rawPromoCode === undefined ? undefined : stringField(rawPromoCode, 'promoCode').trim()
    return this.work.run(async (repo, {inventory}) => {
      await repo.lockCart(actor.id)
      const cart = await repo.cart(actor.id)
      const items: PricedItem[] = []
      for (const line of cart) {
        const product = await inventory.reserve(line.productId, line.quantity)
        if (!product) throw new Failure('conflict','Insufficient stock')
        items.push({...line, name: product.name, priceKopecks: product.priceKopecks, currency: product.currency})
      }
      const amount = total(items, promoCode)
      const order = await repo.create(actor.id, items.map(({currency, ...item}) => item), amount, address)
      await repo.clear(actor.id)
      return order
    })
  }
  list(actor: Actor) {
    return this.work.run(repo => repo.list(orderScope(actor)))
  }
  pay(actor: Actor, id: unknown, choice: PaymentChoice, requested?: unknown) {
    return this.work.run(async (repo, {payments}) => {
      const order = await repo.lockOrder(identifier(id), orderScope(actor))
      if (!order || order.userId !== actor.id) throw new Failure('missing','Order not found')
      const amount = installment(order, requested)
      await payments.pay(order.id, {minorUnits: amount, currency: order.currency}, choice)
      const paidKopecks = order.paidKopecks + amount
      const status = paidKopecks === order.totalKopecks - order.returnedKopecks ? 'paid' : 'pending'
      await repo.setBalance(order.id, status, paidKopecks)
      return {...order, status, paidKopecks}
    })
  }
  returnItems(actor: Actor, id: unknown, items: unknown, rawReason?: unknown) {
    if (actor.role !== 'manager' && actor.role !== 'admin') throw new Failure('forbidden','Staff role required')
    const reason = rawReason === undefined ? 'Возврат товаров' : stringField(rawReason,'reason').trim()
    return this.work.run(async (repo, {payments,inventory}) => {
      const order = await repo.lockOrder(identifier(id), orderScope(actor))
      if (!order) throw new Failure('missing','Order not found')
      const result = priceReturn(order,items)
      const returnId = await repo.saveReturn(order.id,result.items,result.returned,result.amountKopecks,reason)
      if (result.amountKopecks > 0) await payments.refund(order.id,result.amountKopecks,reason,returnId)
      for (const line of result.returned) await inventory.release(line.productId,line.quantity)
      return {id:returnId,orderId:order.id,items:result.returned,amountKopecks:result.amountKopecks,currency:order.currency}
    })
  }
  cancel(actor: Actor, id: unknown, rawReason: unknown) {
    const reason = stringField(rawReason, 'reason').trim()
    return this.transition(identifier(id), orderScope(actor), 'cancelled', async (order, {payments, inventory, notifications}) => {
      if (order.paidKopecks > 0) {
        if (actor.role === 'support') throw new Failure('forbidden', 'Support cannot issue refunds')
        await payments.refund(order.id, order.paidKopecks, reason)
      }
      for (const item of order.items) {
        const remaining = item.quantity - (item.returnedQuantity ?? 0)
        if (remaining > 0) await inventory.release(item.productId, remaining)
      }
      const refund = order.paidKopecks > 0 ? {minorUnits: order.paidKopecks, currency: order.currency} : null
      await notifications.cancelled(order.userId, order.id, refund, reason)
    })
  }
  startAssembly(actor: Actor, id: unknown) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Administrator required')
    return this.work.run(async repo => {
      const order = await repo.lockOrder(identifier(id), orderScope(actor))
      if (!order) throw new Failure('missing','Order not found')
      requireOpenForAssembly(order)
      await repo.startAssembly(order.id)
      return {...order, assemblyStarted: true}
    })
  }
  deliver(actor: Actor, id: unknown) {
    if (actor.role !== 'admin') throw new Failure('forbidden', 'Administrator required')
    return this.transition(identifier(id), orderScope(actor), 'delivered')
  }
  private transition(id: string, scope: OrderScope, status: Exclude<Status, 'pending'>,
    action?: (order: Order, services: OrderServices) => Promise<void>) {
    return this.work.run(async (repo, services) => {
      const order = await repo.lockOrder(id, scope)
      if (!order) throw new Failure('missing','Order not found')
      requireTransition(order, status)
      await action?.(order, services)
      const paidKopecks = status === 'cancelled' ? 0 : order.paidKopecks
      await repo.setBalance(id, status, paidKopecks)
      return {...order, status, paidKopecks}
    })
  }
}
