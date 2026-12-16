import type { Inventory } from '../catalog/application'
import type { OrderPayment } from '../payments/application'
import type { Actor } from '../users/application'
import { Failure, identifier, integer, stringField } from '../shared/domain'
import { CartItem, Order, OrderItem, Status, requirePending, total } from './domain'

export interface OrderRepository {
  lockCart(userId: string): Promise<void>
  cart(userId: string): Promise<CartItem[]>
  setQuantity(userId: string, productId: string, quantity: number): Promise<void>
  clear(userId: string): Promise<void>
  create(userId: string, items: OrderItem[], amount: number): Promise<Order>
  lockOrder(id: string, userId: string): Promise<Order | undefined>
  setStatus(id: string, status: Status): Promise<void>
  list(userId?: string): Promise<Order[]>
}
export interface OrderWork {
  run<T>(work: (repo: OrderRepository, inventory: Inventory) => Promise<T>): Promise<T>
}
export class Orders {
  constructor(private work: OrderWork, private payments: OrderPayment) {}
  cart(actor: Actor) { return this.work.run(repo => repo.cart(actor.id)) }
  setQuantity(actor: Actor, product: unknown, count: unknown) {
    const id = identifier(product)
    const quantity = integer(count, 'quantity')
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(actor.id)
      if (!await inventory.exists(id)) throw new Failure('missing','Product not found')
      await repo.setQuantity(actor.id, id, quantity)
    })
  }
  checkout(actor: Actor) {
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(actor.id)
      const cart = await repo.cart(actor.id)
      if (!cart.length) throw new Failure('conflict','Cart is empty')
      const items: OrderItem[] = []
      for (const line of cart) {
        const product = await inventory.reserve(line.productId, line.quantity)
        if (!product) throw new Failure('conflict','Insufficient stock')
        items.push({...line, name: product.name, priceKopecks: product.priceKopecks})
      }
      const order = await repo.create(actor.id, items, total(items))
      await repo.clear(actor.id)
      return order
    })
  }
  list(actor: Actor) {
    return this.work.run(repo => repo.list(actor.role === 'admin' ? undefined : actor.id))
  }
  pay(actor: Actor, id: unknown, token: unknown) {
    const card = stringField(token,'cardToken')
    return this.transition(actor, identifier(id), 'paid', order => this.payments.pay(order.id, order.totalKopecks, card))
  }
  cancel(actor: Actor, id: unknown) {
    return this.transition(actor, identifier(id), 'cancelled', async (order, inventory) => {
      for (const item of order.items) await inventory.release(item.productId, item.quantity)
    })
  }
  private transition(actor: Actor, id: string, status: Status, action: (order: Order, inventory: Inventory) => Promise<void>) {
    return this.work.run(async (repo, inventory) => {
      const order = await repo.lockOrder(id, actor.id)
      if (!order) throw new Failure('missing','Order not found')
      requirePending(order)
      await action(order, inventory)
      await repo.setStatus(id, status)
      return {...order, status}
    })
  }
}
