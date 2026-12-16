import type { Principal } from '../src/shared/application/Principal';
import type {
  Clock,
  EventPublisher,
  IdGenerator,
  IntegrationEvent,
  TransactionManager,
} from '../src/shared/application/ports';
import type { Page } from '../src/shared/domain/Page';
import { Cart } from '../src/orders/domain/Cart';
import { Order } from '../src/orders/domain/Order';
import type { CartRepository, OrderFilter, OrderRepository } from '../src/orders/domain/repositories';
import type {
  CatalogGateway,
  CatalogProduct,
  ProductQuantity,
  ReservedProduct,
} from '../src/orders/application/ports';
import { ConflictError, NotFoundError } from '../src/shared/domain/errors';
import type { Payment } from '../src/payments/domain/Payment';
import type { PaymentFilter, PaymentRepository } from '../src/payments/domain/PaymentRepository';

/** Тестовые реализации портов: use cases проверяются без Express и PostgreSQL. */

/** Регион, в котором работают сотрудники по умолчанию, и регион доставки тестовых заказов. */
export const REGION = 'RU-MOW';
export const OTHER_REGION = 'RU-SPE';

/** Адрес доставки по умолчанию (регион REGION). */
export const address = { region: REGION, city: 'Москва', line: 'ул. Тверская, д. 1, кв. 1', postalCode: '125009' };
export const otherRegionAddress = { region: OTHER_REGION, city: 'Санкт-Петербург', line: 'Невский пр., д. 1', postalCode: null };

export const customer: Principal = { userId: '00000000-0000-4000-8000-000000000001', role: 'customer', region: null };
export const otherCustomer: Principal = {
  userId: '00000000-0000-4000-8000-000000000002',
  role: 'customer',
  region: OTHER_REGION,
};
export const admin: Principal = { userId: '00000000-0000-4000-8000-0000000000aa', role: 'admin', region: REGION };
export const manager: Principal = { userId: '00000000-0000-4000-8000-0000000000bb', role: 'manager', region: REGION };
export const support: Principal = { userId: '00000000-0000-4000-8000-0000000000cc', role: 'support', region: REGION };

export class FixedClock implements Clock {
  constructor(public current = new Date('2026-01-15T10:00:00Z')) {}
  now(): Date {
    return this.current;
  }
}

export class SequentialIds implements IdGenerator {
  private next = 1;
  newId(): string {
    return `id-${this.next++}`;
  }
}

/** Без настоящей транзакции: after-commit действия копятся и выполняются по flush(). */
export class NoTransaction implements TransactionManager {
  readonly pendingAfterCommit: Array<() => Promise<void>> = [];
  runInTransaction<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
  afterCommit(action: () => Promise<void>): void {
    this.pendingAfterCommit.push(action);
  }
  async flush(): Promise<void> {
    for (const action of this.pendingAfterCommit.splice(0)) await action();
  }
}

export class RecordingPublisher implements EventPublisher {
  readonly published: IntegrationEvent[] = [];
  async publish(event: IntegrationEvent): Promise<void> {
    this.published.push(event);
  }
}

export class InMemoryCartRepository implements CartRepository {
  private readonly carts = new Map<string, { productId: string; quantity: number }[]>();
  async get(customerId: string): Promise<Cart> {
    return Cart.restore(customerId, this.carts.get(customerId) ?? []);
  }
  async save(cart: Cart): Promise<void> {
    this.carts.set(cart.customerId, cart.items);
  }
}

export class InMemoryOrderRepository implements OrderRepository {
  readonly orders = new Map<string, ReturnType<Order['toSnapshot']>>();
  async findById(orderId: string): Promise<Order | null> {
    const snapshot = this.orders.get(orderId);
    return snapshot ? Order.restore(snapshot) : null;
  }
  lockById(orderId: string): Promise<Order | null> {
    return this.findById(orderId);
  }
  async list(filter: OrderFilter, page: Page): Promise<Order[]> {
    return [...this.orders.values()]
      .filter((s) => !filter.customerId || s.customerId === filter.customerId)
      .filter((s) => !filter.deliveryRegion || s.deliveryAddress?.region === filter.deliveryRegion)
      .slice(page.offset, page.offset + page.limit)
      .map((s) => Order.restore(s));
  }
  async add(order: Order): Promise<void> {
    this.orders.set(order.id, order.toSnapshot());
  }
  async update(order: Order): Promise<void> {
    this.orders.set(order.id, order.toSnapshot());
  }
}

export class InMemoryPayments implements PaymentRepository {
  readonly items = new Map<string, Payment>();
  async add(payment: Payment): Promise<void> {
    this.items.set(payment.id, payment);
  }
  async update(payment: Payment): Promise<void> {
    this.items.set(payment.id, payment);
  }
  async findById(id: string): Promise<Payment | null> {
    return this.items.get(id) ?? null;
  }
  lockById(id: string): Promise<Payment | null> {
    return this.findById(id);
  }
  async findByOrderId(orderId: string): Promise<Payment[]> {
    return [...this.items.values()].filter((p) => p.orderId === orderId);
  }
  async list(filter: PaymentFilter, page: Page): Promise<Payment[]> {
    return [...this.items.values()]
      .filter((p) => !filter.orderId || p.orderId === filter.orderId)
      .filter((p) => !filter.customerId || p.customerId === filter.customerId)
      .filter((p) => !filter.orderRegion || p.orderRegion === filter.orderRegion)
      .slice(page.offset, page.offset + page.limit);
  }
}

export class FakeCatalog implements CatalogGateway {
  readonly products = new Map<string, CatalogProduct>();

  addProduct(product: CatalogProduct): void {
    this.products.set(product.productId, { ...product });
  }

  async getProducts(productIds: readonly string[]): Promise<CatalogProduct[]> {
    return productIds.flatMap((id) => {
      const product = this.products.get(id);
      return product ? [{ ...product }] : [];
    });
  }

  async reserve(lines: readonly ProductQuantity[]): Promise<ReservedProduct[]> {
    for (const line of lines) {
      const product = this.products.get(line.productId);
      if (!product) throw new NotFoundError(`Product ${line.productId} not found`);
      if (product.stock < line.quantity) throw new ConflictError('Not enough stock', 'INSUFFICIENT_STOCK');
    }
    return lines.map((line) => {
      const product = this.products.get(line.productId)!;
      this.products.set(line.productId, { ...product, stock: product.stock - line.quantity });
      return {
        productId: product.productId,
        name: product.name,
        unitPriceMinor: product.priceMinor,
        currency: product.currency,
        quantity: line.quantity,
      };
    });
  }

  async release(lines: readonly ProductQuantity[]): Promise<void> {
    for (const line of lines) {
      const product = this.products.get(line.productId)!;
      this.products.set(line.productId, { ...product, stock: product.stock + line.quantity });
    }
  }
}
