/**
 * In-memory адаптеры для тестов use case'ов без БД и HTTP —
 * демонстрируют, что ядро не зависит от инфраструктуры.
 */
import { parseRegion, type Region } from '../src/shared/domain/region';
import { randomUUID } from 'node:crypto';
import type { Clock, IdGenerator, TransactionManager } from '../src/shared/application/ports';
import { Cart } from '../src/orders/domain/Cart';
import type { Order } from '../src/orders/domain/Order';
import type { CartRepository, OrderRepository } from '../src/orders/domain/repositories';
import type {
  CatalogGateway,
  CatalogProduct,
  PaymentsGateway,
  RefundOutcome,
  RefundRequest,
  ReservationResult,
  StockLine,
} from '../src/orders/application/ports';
import type { EventPublisher, IntegrationEvent } from '../src/shared/application/events';

export const fixedClock: Clock = { now: () => new Date('2026-06-01T12:00:00Z') };
export const uuidIds: IdGenerator = { next: () => randomUUID() };

/** Транзакция-заглушка: при ошибке откатывает состояние зарегистрированных фейков. */
export class FakeTx implements TransactionManager {
  private readonly participants: { snapshot(): () => void }[] = [];

  enlist(p: { snapshot(): () => void }): void {
    this.participants.push(p);
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const restores = this.participants.map((p) => p.snapshot());
    try {
      return await fn();
    } catch (error) {
      restores.forEach((r) => r());
      throw error;
    }
  }
}

export class InMemoryCatalog implements CatalogGateway {
  readonly products = new Map<string, CatalogProduct>();

  add(product: CatalogProduct): void {
    this.products.set(product.id, { ...product });
  }

  snapshot(): () => void {
    const copy = new Map([...this.products].map(([k, v]) => [k, { ...v }]));
    return () => {
      this.products.clear();
      copy.forEach((v, k) => this.products.set(k, v));
    };
  }

  async getProducts(ids: readonly string[]): Promise<CatalogProduct[]> {
    return ids.map((id) => this.products.get(id)).filter((p): p is CatalogProduct => !!p).map((p) => ({ ...p }));
  }

  async reserve(lines: readonly StockLine[]): Promise<ReservationResult> {
    for (const line of lines) {
      const p = this.products.get(line.productId);
      if (!p) return { ok: false, reason: 'not_found', productId: line.productId };
      if (p.stock < line.quantity) {
        return { ok: false, reason: 'insufficient_stock', productId: p.id, requested: line.quantity, available: p.stock };
      }
    }
    for (const line of lines) {
      const p = this.products.get(line.productId)!;
      this.products.set(p.id, { ...p, stock: p.stock - line.quantity });
    }
    return { ok: true };
  }

  async release(lines: readonly StockLine[]): Promise<void> {
    for (const line of lines) {
      const p = this.products.get(line.productId)!;
      this.products.set(p.id, { ...p, stock: p.stock + line.quantity });
    }
  }
}

export class InMemoryCarts implements CartRepository {
  private readonly data = new Map<string, { productId: string; quantity: number }[]>();

  snapshot(): () => void {
    const copy = new Map(this.data);
    return () => {
      this.data.clear();
      copy.forEach((v, k) => this.data.set(k, v));
    };
  }

  async get(customerId: string): Promise<Cart> {
    return Cart.restore(customerId, this.data.get(customerId) ?? []);
  }

  async save(cart: Cart): Promise<void> {
    this.data.set(cart.customerId, cart.items);
  }
}

export class InMemoryOrders implements OrderRepository {
  readonly data = new Map<string, Order>();

  snapshot(): () => void {
    const copy = new Map(this.data);
    return () => {
      this.data.clear();
      copy.forEach((v, k) => this.data.set(k, v));
    };
  }

  async findById(id: string): Promise<Order | null> {
    return this.data.get(id) ?? null;
  }

  findByIdForUpdate(id: string): Promise<Order | null> {
    return this.findById(id);
  }

  async listVisible(filter: { customerId: string; region: Region | null }): Promise<Order[]> {
    return [...this.data.values()].filter(
      (o) => o.customerId === filter.customerId || (filter.region !== null && o.region === filter.region),
    );
  }

  async save(order: Order): Promise<void> {
    this.data.set(order.id, order);
  }
}

export class FakePayments implements PaymentsGateway {
  readonly refunds: RefundRequest[] = [];
  failWith: string | null = null;

  snapshot(): () => void {
    const length = this.refunds.length;
    return () => {
      this.refunds.length = length;
    };
  }

  async refund(request: RefundRequest): Promise<RefundOutcome> {
    if (this.failWith) return { ok: false, reason: this.failWith };
    this.refunds.push(request);
    return { ok: true, refundId: `refund-${this.refunds.length}`, amountKopecks: request.amountKopecks, currency: request.currency, method: 'card' };
  }
}

/** Публикатор событий: в тестах события, опубликованные в откатанной транзакции, тоже откатываются. */
export class FakeEvents implements EventPublisher {
  readonly published: IntegrationEvent[] = [];

  snapshot(): () => void {
    const length = this.published.length;
    return () => {
      this.published.length = length;
    };
  }

  async publish(event: IntegrationEvent): Promise<void> {
    this.published.push(event);
  }
}

/** Адрес доставки и регион по умолчанию в unit-тестах. */
export const TEST_REGION: Region = parseRegion('RU-MOW');
export const TEST_ADDRESS = { region: 'RU-MOW', city: 'Москва', street: 'Тверская, 1' } as const;
