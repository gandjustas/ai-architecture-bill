import { createApp } from './app';
import { createTokenService } from './auth';
import { loadEnv, readConfig } from './config';
import { createPool } from './db';
import { StubPaymentGateway } from './payment/gateway';
import { StubPayPalClient } from './payment/paypal';
import { CardPaymentProvider, PayPalPaymentProvider } from './payment/providers';
import { StubNotifier } from './notifications/notifier';
import { migrate } from './schema';
import { dispatchNotifications, startNotificationRetries } from './services/notifications';
import { ensureAdmin } from './services/users';

async function main(): Promise<void> {
  loadEnv();
  const config = readConfig();
  const pool = createPool(config.databaseUrl);
  await migrate(pool);
  if (config.adminEmail && config.adminPassword) {
    await ensureAdmin(pool, config.adminEmail, config.adminPassword, config.adminRegion);
  }

  const paypal = new StubPayPalClient(`${config.publicUrl}/paypal-sandbox/checkoutnow`);
  const notifier = new StubNotifier(true);
  const app = createApp({
    pool,
    tokens: createTokenService(config.jwtSecret, config.jwtExpiresIn),
    payments: {
      card: new CardPaymentProvider(new StubPaymentGateway()),
      paypal: new PayPalPaymentProvider(paypal),
    },
    notifier,
    paypalSandbox: paypal,
  });
  // Deliver whatever was left unsent before a restart, then keep retrying periodically.
  await dispatchNotifications(pool, notifier);
  const stopRetries = startNotificationRetries(pool, notifier);

  const server = app.listen(config.port, () => {
    console.log(`Order service listening on port ${config.port}`);
  });

  const shutdown = () => {
    stopRetries();
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
