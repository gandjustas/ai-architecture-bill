import express, { Express } from 'express';
import { Pool } from 'pg';
import { uuidGenerator, systemClock } from '../shared/infrastructure/misc';
import { authMiddleware, errorHandler } from '../shared/infrastructure/http';
import { Authenticate, CreateUserByAdmin, LoginUser, RegisterUser } from '../users/application/useCases';
import { PgUserRepository, usersSchema } from '../users/infrastructure/PgUserRepository';
import { HmacTokenService, ScryptPasswordHasher } from '../users/infrastructure/security';
import { usersRouter } from '../users/infrastructure/http';
import { CreateProduct, GetProduct, ListProducts, StockService, UpdateProduct } from '../catalog/application/useCases';
import { PgProductRepository, catalogSchema } from '../catalog/infrastructure/PgProductRepository';
import { catalogRouter } from '../catalog/infrastructure/http';
import {
  AddToCart, CancelOrder, Checkout, GetCart, GetOrder, ListOrders, MarkOrderDelivered, OrderPaymentService, RefundOrderItems, StartOrderAssembly, RemoveFromCart
} from '../orders/application/useCases';
import { PgCartRepository, PgOrderRepository, ordersSchema } from '../orders/infrastructure/PgOrdersRepositories';
import { ordersRouter } from '../orders/infrastructure/http';
import { CatalogGateway, Notifier, PaymentRefunds } from '../orders/application/ports';
import { StubNotifier } from '../orders/infrastructure/StubNotifier';
import { ListPayments, PayOrder, RefundOrderPayment } from '../payments/application/useCases';
import { OrdersPort } from '../payments/application/ports';
import { CardProcessor, PayPalApi, PayPalProcessor } from '../payments/infrastructure/processors';
import { PgPaymentRepository, paymentsSchema } from '../payments/infrastructure/PgPaymentRepository';
import { StubPaymentGateway } from '../payments/infrastructure/StubPaymentGateway';
import { paymentsRouter } from '../payments/infrastructure/http';

export interface AppOptions {
  pool: Pool;
  tokenSecret: string;
  cardGateway?: StubPaymentGateway;
  paypalApi?: PayPalApi;
  notifier?: Notifier;
}

export async function migrate(pool: Pool): Promise<void> {
  // single advisory lock so parallel starters do not race on DDL
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(424242)');
    for (const s of [usersSchema, catalogSchema, ordersSchema, paymentsSchema]) await c.query(s);
    await c.query('SELECT pg_advisory_unlock(424242)');
  } finally { c.release(); }
}

/** Composition root: the only place where contexts are wired together via adapters. */
export function buildApp(opts: AppOptions) {
  const { pool } = opts;

  // users
  const userRepo = new PgUserRepository(pool);
  const tokens = new HmacTokenService(opts.tokenSecret);
  const register = new RegisterUser(userRepo, new ScryptPasswordHasher(), uuidGenerator, systemClock);
  const login = new LoginUser(userRepo, new ScryptPasswordHasher(), tokens);
  const authenticate = new Authenticate(userRepo, tokens);

  // catalog
  const productRepo = new PgProductRepository(pool);
  const stock = new StockService(productRepo);

  // orders -> catalog adapter
  const catalogGateway: CatalogGateway = {
    findProducts: async (ids) => (await stock.findProducts(ids)).map((p) => ({ id: p.id, name: p.name, priceCents: p.priceCents, currency: p.currency, stock: p.stock })),
    reserve: (items) => stock.reserve(items),
    release: (items) => stock.release(items)
  };
  const cartRepo = new PgCartRepository(pool);
  const orderRepo = new PgOrderRepository(pool);
  // payments -> orders adapter
  const orderPayments = new OrderPaymentService(orderRepo);
  const ordersPort: OrdersPort = {
    getPayable: (actor, id) => orderPayments.getPayable(actor, id),
    recordPayment: (id, amount) => orderPayments.recordPayment(id, amount)
  };
  const processors = [new CardProcessor(opts.cardGateway), new PayPalProcessor(opts.paypalApi)];
  const paymentRepo = new PgPaymentRepository(pool);
  const payOrder = new PayOrder(ordersPort, processors, paymentRepo, uuidGenerator, systemClock);
  const refundOrderPayment = new RefundOrderPayment(processors, paymentRepo, uuidGenerator, systemClock);

  const notifier = opts.notifier ?? new StubNotifier();
  // orders -> payments adapter
  const paymentRefunds: PaymentRefunds = { refundOrder: (id, reason, amount) => refundOrderPayment.execute(id, reason, amount) };
  const orderUseCases = {
    addToCart: new AddToCart(cartRepo, catalogGateway),
    removeFromCart: new RemoveFromCart(cartRepo, catalogGateway),
    getCart: new GetCart(cartRepo, catalogGateway),
    checkout: new Checkout(cartRepo, orderRepo, catalogGateway, uuidGenerator, systemClock),
    cancel: new CancelOrder(orderRepo, catalogGateway, paymentRefunds, notifier),
    deliver: new MarkOrderDelivered(orderRepo, notifier),
    startAssembly: new StartOrderAssembly(orderRepo, systemClock),
    refundItems: new RefundOrderItems(orderRepo, catalogGateway, paymentRefunds, notifier),
    list: new ListOrders(orderRepo),
    get: new GetOrder(orderRepo)
  };

  const auth = authMiddleware((t) => authenticate.execute(t));
  const app: Express = express();
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (_req, res) => { res.json({ ok: true }); });
  app.use(usersRouter(register, login, auth, new CreateUserByAdmin(register)));
  app.use(catalogRouter(auth, {
    create: new CreateProduct(productRepo, uuidGenerator, systemClock),
    update: new UpdateProduct(productRepo), list: new ListProducts(productRepo), get: new GetProduct(productRepo)
  }));
  app.use(paymentsRouter(auth, payOrder, new ListPayments(paymentRepo)));
  app.use(ordersRouter(auth, orderUseCases));
  app.use((_req, res) => { res.status(404).json({ error: { code: 'not_found', message: 'Not found' } }); });
  app.use(errorHandler);

  return { app, registerUser: register, notifier };
}
