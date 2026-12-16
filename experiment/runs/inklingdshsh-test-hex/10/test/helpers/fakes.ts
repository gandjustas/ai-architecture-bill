import { randomUUID } from 'node:crypto';
import type { UsersRepository } from '../../src/contexts/users/ports/userRepository.js';
import type { ProductsRepository, StockService } from '../../src/contexts/catalog/ports/productRepository.js';
import type { CartsRepository } from '../../src/contexts/orders/ports/cartRepository.js';
import type { OrdersRepository, CreateOrderInput } from '../../src/contexts/orders/ports/orderRepository.js';
import type { PaymentsRepository } from '../../src/contexts/payments/ports/paymentRepository.js';
import type { RefundsRepository } from '../../src/contexts/payments/ports/refundRepository.js';
import type { TransactionHandle, TransactionManager } from '../../src/shared/transaction.js';
import type { Payment, PaymentMethod, PaymentStatus } from '../../src/contexts/payments/domain/payment.js';
import type { Refund, RefundStatus, RefundItem } from '../../src/contexts/payments/domain/refund.js';
import type { Order, OrderItem, OrderStatus } from '../../src/contexts/orders/domain/order.js';
import type { NotificationService, OrderCancelledNotification } from '../../src/contexts/orders/ports/notificationService.js';
import type { CartItem } from '../../src/contexts/orders/domain/cart.js';
import type { Product } from '../../src/contexts/catalog/domain/product.js';
import type { User, UserRole } from '../../src/contexts/users/domain/user.js';
import type { Currency } from '../../src/shared/currency.js';

/* ---------- Users ---------- */

export class FakeUsersRepository implements UsersRepository {
  rows: User[] = [];

  async findByEmail(email: string): Promise<User | null> {
    return this.rows.find((r) => r.email === email) ?? null;
  }
  async findById(id: string): Promise<User | null> {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  async create(data: { email: string; passwordHash: string; role: UserRole; region?: string | null }): Promise<User> {
    const user: User = {
      id: randomUUID(),
      email: data.email,
      passwordHash: data.passwordHash,
      role: data.role,
      region: data.region ?? null,
      createdAt: new Date(),
    };
    this.rows.push(user);
    return structuredClone(user);
  }
  async setRegion(id: string, region: string): Promise<User> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('user not found');
    row.region = region;
    return structuredClone(row);
  }
  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: User[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- Products (+ StockService) ---------- */

export class FakeProductsRepository implements ProductsRepository, StockService {
  rows: Product[] = [];

  async findAll(): Promise<Product[]> {
    return structuredClone(this.rows);
  }
  async findById(id: string): Promise<Product | null> {
    const row = this.rows.find((r) => r.id === id);
    return row ? structuredClone(row) : null;
  }
  async create(data: { name: string; priceKopecks: number; stock: number; currency: Currency }): Promise<Product> {
    const product: Product = {
      id: randomUUID(),
      name: data.name,
      priceKopecks: data.priceKopecks,
      stock: data.stock,
      currency: data.currency,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(product);
    return structuredClone(product);
  }
  async update(
    id: string,
    patch: Partial<Pick<Product, 'name' | 'priceKopecks' | 'stock' | 'currency'>>,
  ): Promise<Product> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('product not found');
    Object.assign(row, patch, { updatedAt: new Date() });
    return structuredClone(row);
  }

  async getStock(productId: string): Promise<number | null> {
    const row = this.rows.find((r) => r.id === productId);
    return row ? row.stock : null;
  }
  async decrementStock(productId: string, quantity: number): Promise<boolean> {
    const row = this.rows.find((r) => r.id === productId);
    if (!row || row.stock < quantity) return false;
    row.stock -= quantity;
    row.updatedAt = new Date();
    return true;
  }
  async incrementStock(productId: string, quantity: number): Promise<void> {
    const row = this.rows.find((r) => r.id === productId);
    if (row) {
      row.stock += quantity;
      row.updatedAt = new Date();
    }
  }
  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: Product[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- Carts ---------- */

interface OwnedCartItem extends CartItem {
  userId: string;
}

export class FakeCartsRepository implements CartsRepository {
  rows: OwnedCartItem[] = [];

  async get(userId: string): Promise<CartItem[]> {
    return structuredClone(
      this.rows
        .filter((r) => r.userId === userId)
        .map(({ userId: _u, ...item }) => item),
    );
  }
  async add(userId: string, productId: string, quantity: number): Promise<void> {
    const existing = this.rows.find((r) => r.userId === userId && r.productId === productId);
    if (existing) {
      existing.quantity += quantity;
    } else {
      this.rows.push({ userId, productId, quantity });
    }
  }
  async remove(userId: string, productId: string): Promise<void> {
    this.rows = this.rows.filter(
      (r) => !(r.userId === userId && r.productId === productId),
    );
  }
  async clear(userId: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.userId !== userId);
  }
  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: OwnedCartItem[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- Orders ---------- */

export class FakeOrdersRepository implements OrdersRepository {
  rows: Order[] = [];

  async createWithItems(input: CreateOrderInput): Promise<Order> {
    const id = randomUUID();
    const items: OrderItem[] = input.items.map((item) => ({
      id: randomUUID(),
      orderId: id,
      productId: item.productId,
      quantity: item.quantity,
      priceKopecks: item.priceKopecks,
    }));
    const order: Order = {
      id,
      userId: input.userId,
      status: 'pending_payment',
      subtotalKopecks: input.subtotalKopecks,
      discountKopecks: input.discountKopecks,
      promoCode: input.promoCode,
      totalKopecks: input.subtotalKopecks - input.discountKopecks,
      currency: input.currency,
      items,
      createdAt: new Date(),
      paidAt: null,
      deliveredAt: null,
      cancelledAt: null,
      assemblyStartedAt: null,
      deliveryRegion: input.deliveryRegion,
    };
    this.rows.push(order);
    return structuredClone(order);
  }
  async findById(id: string): Promise<Order | null> {
    const row = this.rows.find((r) => r.id === id);
    return row ? structuredClone(row) : null;
  }
  async findByUserId(userId: string): Promise<Order[]> {
    return structuredClone(
      this.rows
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }
  async findAll(): Promise<Order[]> {
    return structuredClone(
      [...this.rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }
  async findByRegion(region: string): Promise<Order[]> {
    return structuredClone(
      this.rows
        .filter((r) => r.deliveryRegion !== null && r.deliveryRegion.trim().toLowerCase() === region.trim().toLowerCase())
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }
  async updateStatus(
    id: string,
    status: OrderStatus,
    fields?: {
      paidAt?: Date | null;
      deliveredAt?: Date | null;
      cancelledAt?: Date | null;
      assemblyStartedAt?: Date | null;
    },
  ): Promise<Order> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('order not found');
    row.status = status;
    if (fields?.paidAt !== undefined) row.paidAt = fields.paidAt;
    if (fields?.deliveredAt !== undefined) row.deliveredAt = fields.deliveredAt;
    if (fields?.cancelledAt !== undefined) row.cancelledAt = fields.cancelledAt;
    if (fields?.assemblyStartedAt !== undefined) row.assemblyStartedAt = fields.assemblyStartedAt;
    return structuredClone(row);
  }
  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: Order[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- Payments ---------- */

export class FakePaymentsRepository implements PaymentsRepository {
  rows: Payment[] = [];

  async create(input: {
    orderId: string;
    amountKopecks: number;
    currency: Currency;
    method: PaymentMethod;
    status?: PaymentStatus;
    cardLast4?: string | null;
    providerRef?: string | null;
  }): Promise<Payment> {
    const payment: Payment = {
      id: randomUUID(),
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      method: input.method,
      status: input.status ?? 'pending',
      cardLast4: input.cardLast4 ?? null,
      providerRef: input.providerRef ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(payment);
    return structuredClone(payment);
  }
  async updateStatus(
    id: string,
    status: PaymentStatus,
    fields?: { cardLast4?: string | null; providerRef?: string | null },
  ): Promise<Payment> {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('payment not found');
    row.status = status;
    if (fields?.cardLast4 !== undefined) row.cardLast4 = fields.cardLast4;
    if (fields?.providerRef !== undefined) row.providerRef = fields.providerRef;
    row.updatedAt = new Date();
    return structuredClone(row);
  }
  async findById(id: string): Promise<Payment | null> {
    const row = this.rows.find((r) => r.id === id);
    return row ? structuredClone(row) : null;
  }
  async findByOrderId(orderId: string): Promise<Payment[]> {
    return structuredClone(this.rows.filter((r) => r.orderId === orderId));
  }
  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: Payment[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- PayPal gateway (in-memory) ---------- */

export class FakePayPalGateway {
  // failure switches for the two steps
  failCreate = false;
  failCapture = false;
  createOrderCalls = 0;
  captureOrderCalls = 0;
  lastChargedAmountKopecks: number | null = null;

  async createOrder(input: { amountKopecks: number; currency: Currency }) {
    this.createOrderCalls += 1;
    this.lastChargedAmountKopecks = input.amountKopecks;
    if (this.failCreate) {
      return { success: false, failureReason: 'paypal order creation blocked' };
    }
    return { success: true, orderId: `PAYPAL-${randomUUID()}` };
  }

  async captureOrder(orderId: string) {
    this.captureOrderCalls += 1;
    if (this.failCapture) {
      return { success: false, failureReason: 'paypal capture failed' };
    }
    return { success: true, captureId: `PAYPAL-CAPTURE-${randomUUID()}` };
  }

  failRefund = false;
  refundCalls = 0;

  async refundCapture(input: { captureId: string; amountKopecks?: number; currency?: Currency }) {
    this.refundCalls += 1;
    if (this.failRefund) {
      return { success: false, failureReason: 'paypal refund failed' };
    }
    return { success: true, refundId: `PAYPAL-REFUND-${randomUUID()}` };
  }
}

/* ---------- Refunds ---------- */

export class FakeRefundsRepository implements RefundsRepository {
  rows: Refund[] = [];

  async create(input: {
    orderId: string;
    paymentId: string;
    method: PaymentMethod;
    amountKopecks: number;
    currency: Currency;
    status?: RefundStatus;
    providerRef?: string | null;
    reason?: string | null;
    items?: RefundItem[] | null;
  }): Promise<Refund> {
    const refund: Refund = {
      id: randomUUID(),
      orderId: input.orderId,
      paymentId: input.paymentId,
      method: input.method,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      status: input.status ?? 'succeeded',
      providerRef: input.providerRef ?? null,
      reason: input.reason ?? null,
      items: input.items ? structuredClone(input.items) : null,
      createdAt: new Date(),
    };
    this.rows.push(refund);
    return structuredClone(refund);
  }

  async findByOrderId(orderId: string): Promise<Refund[]> {
    return structuredClone(this.rows.filter((r) => r.orderId === orderId));
  }

  snapshot() {
    return structuredClone(this.rows);
  }
  restore(snap: Refund[]) {
    this.rows = structuredClone(snap);
  }
}

/* ---------- Notifications ---------- */

export class FakeNotificationService implements NotificationService {
  readonly sent: OrderCancelledNotification[] = [];

  async sendOrderCancelled(notification: OrderCancelledNotification): Promise<void> {
    this.sent.push(structuredClone(notification));
  }

  reset() {
    this.sent.length = 0;
  }
}

/* ---------- Transaction manager (atomic fake) ---------- */

export class FakeTransactionManager implements TransactionManager {
  constructor(
    private readonly repos: Array<{
      snapshot(): unknown;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      restore: (snap: any) => void;
    }>,
  ) {}

  async withTransaction<T>(fn: (tx: TransactionHandle) => Promise<T>): Promise<T> {
    const snapshots = this.repos.map((r) => ({ r, snap: r.snapshot() }));
    const tx: TransactionHandle = {
      query: async <Q = Record<string, unknown>>() => ({ rows: [] as Q[] }),
    };
    try {
      return await fn(tx);
    } catch (err) {
      for (const { r, snap } of snapshots) {
        r.restore(snap);
      }
      throw err;
    }
  }
}
