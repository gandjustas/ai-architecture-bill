import { Failure, integer, stringField } from '../shared/domain'
import type { Actor } from '../users/application'
import { Currency, currencyCode } from '../shared/money'
export interface Product { id: string; name: string; priceKopecks: number; currency: Currency; stock: number }
export interface CatalogRepository {
  list(): Promise<Product[]>
  create(product: Omit<Product,'id'>): Promise<Product>
}
export interface Inventory {
  exists(id: string): Promise<boolean>
  reserve(id: string, quantity: number): Promise<Product | undefined>
  release(id: string, quantity: number): Promise<void>
}
export class Catalog {
  constructor(private repo: CatalogRepository) {}
  list() { return this.repo.list() }
  create(actor: Actor, name: unknown, price: unknown, stock: unknown, currency?: unknown) {
    if (actor.role !== 'admin') throw new Failure('forbidden','Administrator required')
    return this.repo.create({name: stringField(name,'name').trim(), priceKopecks: integer(price,'priceKopecks'), currency: currencyCode(currency), stock: integer(stock,'stock')})
  }
}
