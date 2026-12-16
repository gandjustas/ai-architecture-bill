import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { Application, AppConfig, createApplication } from '../../src/composition-root';
import { DEFAULT_ADDRESS, DEFAULT_REGION } from './fixtures';

export const VALID_CARD = { number: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' };
export const DECLINED_CARD = { number: '4000000000000002', expMonth: 12, expYear: 2099, cvc: '123' };

export const ADMIN_EMAIL = 'admin@shop.test';
export const ADMIN_PASSWORD = 'admin-password-1';

export interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export interface Account {
  id: string;
  email: string;
  token: string;
}

/** Real application wired to the PostgreSQL database from DATABASE_URL, listening on an ephemeral port. */
/** The reason `cancel` sends unless a test says otherwise. */
export const DEFAULT_CANCEL_REASON = 'changed my mind';

export class TestEnv {
  private counter = 0;

  private constructor(
    readonly application: Application,
    private readonly server: Server,
    readonly baseUrl: string,
  ) {}

  static async start(overrides: Partial<AppConfig> = {}): Promise<TestEnv> {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL must be set to run the tests');
    }
    const application = createApplication({ databaseUrl, tokenSecret: 'test-secret', ...overrides });
    await application.migrate();
    const server = createServer(application.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return new TestEnv(application, server, `http://127.0.0.1:${port}`);
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await this.application.close();
  }

  /** Empties every table so each test starts from a clean state. */
  async reset(): Promise<void> {
    await this.application.pool.query(
      'TRUNCATE users, products, cart_items, orders, order_items, payments, refunds',
    );
  }

  async call(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }

  async registerCustomer(email?: string, region?: string): Promise<Account> {
    const address = email ?? `customer${++this.counter}@shop.test`;
    const password = 'customer-password-1';
    const registered = await this.call('POST', '/auth/register', {
      body: { email: address, password, ...(region === undefined ? {} : { region }) },
    });
    if (registered.status !== 201) throw new Error('registration failed: ' + JSON.stringify(registered));
    const login = await this.call('POST', '/auth/login', { body: { email: address, password } });
    return { id: registered.body.id, email: address, token: login.body.token };
  }

  /** The administrator of `region` (the default region unless told otherwise). */
  async admin(region: string = DEFAULT_REGION): Promise<Account> {
    await this.application.ensureAdmin(ADMIN_EMAIL, ADMIN_PASSWORD, region);
    const login = await this.call('POST', '/auth/login', {
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    return { id: login.body.user.id, email: ADMIN_EMAIL, token: login.body.token };
  }

  /** An administrator creates a staff account (manager, support, ...) and the account logs in. */
  async staff(
    role: 'manager' | 'support' | 'admin',
    email?: string,
    region: string = DEFAULT_REGION,
  ): Promise<Account> {
    const admin = await this.admin();
    const address = email ?? `${role}${++this.counter}@shop.test`;
    const password = 'staff-password-1';
    const created = await this.call('POST', '/users', { token: admin.token, body: { email: address, password, role, region } });
    if (created.status !== 201) throw new Error('staff creation failed: ' + JSON.stringify(created));
    const login = await this.call('POST', '/auth/login', { body: { email: address, password } });
    return { id: created.body.id, email: address, token: login.body.token };
  }

  async createProduct(
    admin: Account,
    product: { name?: string; priceKopecks?: number; stock?: number; currency?: string } = {},
  ) {
    const reply = await this.call('POST', '/products', {
      token: admin.token,
      body: {
        name: product.name ?? `Product ${++this.counter}`,
        priceKopecks: product.priceKopecks ?? 10000,
        stock: product.stock ?? 10,
        ...(product.currency === undefined ? {} : { currency: product.currency }),
      },
    });
    if (reply.status !== 201) throw new Error('product creation failed: ' + JSON.stringify(reply));
    return reply.body as {
      id: string;
      name: string;
      priceKopecks: number;
      currency: string;
      stock: number;
    };
  }

  async stockOf(productId: string): Promise<number> {
    const reply = await this.call('GET', `/products/${productId}`);
    return reply.body.stock;
  }

  async addToCart(customer: Account, productId: string, quantity: number): Promise<Reply> {
    return this.call('POST', '/cart/items', { token: customer.token, body: { productId, quantity } });
  }

  /** `promoCode` is sent in the body only when given (so `null` can be tested as well). */
  async checkout(
    customer: Account,
    promoCode?: unknown,
    deliveryAddress: unknown = DEFAULT_ADDRESS,
  ): Promise<Reply> {
    return this.call('POST', '/orders', {
      token: customer.token,
      body: { deliveryAddress, ...(promoCode === undefined ? {} : { promoCode }) },
    });
  }

  /** Puts `quantity` units into the customer's cart and checks out; returns the created order. */
  async placeOrder(
    customer: Account,
    productId: string,
    quantity = 1,
    promoCode?: unknown,
    deliveryAddress: unknown = DEFAULT_ADDRESS,
  ) {
    const added = await this.addToCart(customer, productId, quantity);
    if (added.status !== 201) throw new Error('add to cart failed: ' + JSON.stringify(added));
    const order = await this.checkout(customer, promoCode, deliveryAddress);
    if (order.status !== 201) throw new Error('checkout failed: ' + JSON.stringify(order));
    return order.body as {
      id: string;
      status: string;
      totalKopecks: number;
      subtotalKopecks: number;
      discountKopecks: number;
      discountPercent: number;
      promoCode: string | null;
      assemblyStarted: boolean;
      assemblyStartedAt: string | null;
      deliveryRegion: string | null;
    };
  }

  pay(customer: Account, orderId: string, card: unknown = VALID_CARD): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/pay`, { token: customer.token, body: { card } });
  }

  /** Pays only `amountKopecks` of the order, by card (default) or PayPal. */
  payPart(
    customer: Account,
    orderId: string,
    amountKopecks: unknown,
    how: 'card' | 'paypal' = 'card',
    card: unknown = VALID_CARD,
  ): Promise<Reply> {
    const method = how === 'card' ? { card } : { method: 'paypal', paypal: { email: 'buyer@paypal.test' } };
    return this.call('POST', `/orders/${orderId}/pay`, {
      token: customer.token,
      body: { ...method, amountKopecks },
    });
  }

  payWithPayPal(customer: Account, orderId: string, email: unknown = 'buyer@paypal.test'): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/pay`, {
      token: customer.token,
      body: { method: 'paypal', paypal: { email } },
    });
  }

  deliver(account: Account, orderId: string): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/deliver`, { token: account.token });
  }

  cancel(account: Account, orderId: string, reason: unknown = DEFAULT_CANCEL_REASON): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/cancel`, { token: account.token, body: { reason } });
  }

  /** Returns money for some items of the order, without cancelling it. */
  refundItems(
    account: Account,
    orderId: string,
    items: unknown,
    reason: unknown = 'item returned',
  ): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/refund`, { token: account.token, body: { items, reason } });
  }

  startAssembly(account: Account, orderId: string): Promise<Reply> {
    return this.call('POST', `/orders/${orderId}/start-assembly`, { token: account.token });
  }
}
