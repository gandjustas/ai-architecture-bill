import { loadConfig } from './config.js';
import { createDeps } from './composition.js';
import { buildApp } from './infrastructure/http/app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const deps = await createDeps(config);
  const app = buildApp({
    registerUser: deps.registerUser,
    loginUser: deps.loginUser,
    listProducts: deps.listProducts,
    createProduct: deps.createProduct,
    updateProduct: deps.updateProduct,
    getCart: deps.getCart,
    addCartItem: deps.addCartItem,
    removeCartItem: deps.removeCartItem,
    placeOrder: deps.placeOrder,
    listOrders: deps.listOrders,
    getOrder: deps.getOrder,
    cancelOrder: deps.cancelOrder,
    refundOrderItems: deps.refundOrderItems,
    deliverOrder: deps.deliverOrder,
    startAssembly: deps.startAssembly,
    payOrder: deps.payOrder,
    getOrderPayments: deps.getOrderPayments,
    tokens: deps.tokens,
  });

  const server = app.listen(config.port, () => {
    console.log(`online-store listening on port ${config.port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    server.close(() => {
      deps.pool.end().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('failed to start', err);
  process.exit(1);
});
