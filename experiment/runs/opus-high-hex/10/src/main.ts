import { Pool } from 'pg';
import { createCatalogModule } from './catalog/module';
import { createNotificationsModule } from './notifications/module';
import { createOrdersModule } from './orders/module';
import { createPaymentsModule } from './payments/module';
import { loadConfig } from './platform/config';
import { PgDatabase } from './platform/db/PgDatabase';
import { InMemoryEventBus } from './platform/events/InMemoryEventBus';
import { createApp } from './platform/http/app';
import { SystemClock, UuidGenerator } from './platform/system';
import { createUsersModule } from './users/module';

/** Composition root: единственное место, где контексты соединяются друг с другом. */
async function main(): Promise<void> {
  const config = loadConfig();
  const pool = new Pool({ connectionString: config.databaseUrl });
  const db = new PgDatabase(pool);
  const eventBus = new InMemoryEventBus();
  const clock = new SystemClock();
  const ids = new UuidGenerator();

  const users = createUsersModule({
    db,
    tx: db,
    ids,
    clock,
    tokenSecret: config.tokenSecret,
    tokenTtlSeconds: config.tokenTtlSeconds,
  });
  const catalog = createCatalogModule({ db, tx: db, ids, clock });
  const orders = createOrdersModule({
    db,
    tx: db,
    ids,
    clock,
    publisher: eventBus,
    subscriber: eventBus,
    catalogApi: catalog.api,
  });
  const payPalSandboxPath = '/paypal-sandbox';
  const payments = createPaymentsModule({
    db,
    tx: db,
    ids,
    clock,
    publisher: eventBus,
    subscriber: eventBus,
    ordersApi: orders.api,
    paypal: { ...config.paypal, sandboxBaseUrl: `${config.publicBaseUrl}${payPalSandboxPath}` },
  });
  // Подписывается после payments: при отмене сначала возвращаются деньги, затем ставится в очередь уведомление.
  createNotificationsModule({ tx: db, subscriber: eventBus, usersApi: users.api });

  if (config.admin) {
    const outcome = await users.ensureAdminAccount.execute(config.admin);
    if (outcome === 'created') console.log(`Administrator account ${config.admin.email} created`);
    if (outcome === 'region_assigned') console.log(`Administrator ${config.admin.email} assigned to region ${config.admin.region}`);
    if (!config.admin.region) console.warn('ADMIN_REGION is not set: the administrator sees no orders until a region is assigned');
  }

  const app = createApp({
    authenticator: users.authenticator,
    routes: [
      { path: '/auth', router: users.router },
      { path: '/users', router: users.adminRouter },
      { path: '/products', router: catalog.router },
      { path: '/cart', router: orders.cartRouter },
      { path: '/orders', router: orders.orderRouter },
      { path: '/payments', router: payments.router },
      // Имитация внешнего PayPal (страница подтверждения оплаты); в проде её нет.
      { path: payPalSandboxPath, router: payments.payPalSandboxRouter },
    ],
  });

  const server = app.listen(config.port, () => {
    console.log(`Order service listening on port ${config.port}`);
  });

  const shutdown = (): void => {
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
