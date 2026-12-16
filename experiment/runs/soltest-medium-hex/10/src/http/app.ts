import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import type { Product } from '../catalog/domain';
import type { Catalog } from '../catalog/use-cases';
import type { CartItem, DeliveryAddress, Order } from '../orders/domain';
import type { Orders } from '../orders/use-cases';
import type { PaymentSelection } from '../payments/contract';
import type { PaymentHistory } from '../payments/payment-history';
import { parseCurrency } from '../shared/currency';
import { AppError, type ErrorCode } from '../shared/errors';
import type { User } from '../users/contract';
import type { Users } from '../users/use-cases';

const statusByCode: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  EMPTY_CART: 409,
  EMAIL_TAKEN: 409,
  INSUFFICIENT_STOCK: 409,
  MIXED_CURRENCIES: 409,
  ORDER_STATE: 409,
  ORDER_BELOW_PAYMENT_MINIMUM: 409,
  PAYMENT_EXCEEDS_BALANCE: 409,
  REFUND_EXCEEDS_PAID: 409,
  RETURN_QUANTITY_EXCEEDED: 409,
  PAYMENT_DECLINED: 402,
};

function objectBody(request: Request): Record<string, unknown> {
  const body: unknown = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('INVALID_INPUT', 'A JSON object is required');
  }
  return body as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new AppError('INVALID_INPUT', `${key} must be a string`);
  }
  return value;
}

function numberField(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  if (typeof value !== 'number') throw new AppError('INVALID_INPUT', `${key} must be a number`);
  return value;
}

function deliveryAddress(value: unknown): DeliveryAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('INVALID_INPUT', 'deliveryAddress must be an object');
  }
  const address = value as Record<string, unknown>;
  return { region: stringField(address, 'region'), addressLine: stringField(address, 'addressLine') };
}

function productInput(body: Record<string, unknown>): Omit<Product, 'id'> {
  const currency = body.currency === undefined ? 'RUB' : parseCurrency(body.currency);
  const usesKopecks = 'priceKopecks' in body;
  if (usesKopecks && (currency !== 'RUB' || 'priceMinorUnits' in body)) {
    throw new AppError('INVALID_INPUT', 'priceKopecks can only be used as the sole price field for RUB');
  }
  return {
    name: stringField(body, 'name'),
    priceMinorUnits: numberField(body, usesKopecks ? 'priceKopecks' : 'priceMinorUnits'),
    currency,
    stock: numberField(body, 'stock'),
  };
}

function productResponse(product: Product) {
  return product.currency === 'RUB' ? { ...product, priceKopecks: product.priceMinorUnits } : product;
}

function orderResponse(order: Order) {
  if (order.currency !== 'RUB') return order;
  return {
    ...order,
    totalKopecks: order.totalMinorUnits,
    items: order.items.map(item => ({ ...item, unitPriceKopecks: item.unitPriceMinorUnits })),
  };
}

function paymentSelection(body: Record<string, unknown>): PaymentSelection {
  const { method = 'card' } = body;
  switch (method) {
    case 'card':
      if ('approvalId' in body) throw new AppError('INVALID_INPUT', 'approvalId requires PayPal');
      return { method, cardToken: stringField(body, 'cardToken') };
    case 'paypal':
      if ('cardToken' in body) throw new AppError('INVALID_INPUT', 'cardToken requires card payment');
      return { method, approvalId: stringField(body, 'approvalId') };
    default:
      throw new AppError('INVALID_INPUT', 'Payment method must be card or paypal');
  }
}

function uuidField(id: unknown, key: string): string {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
    throw new AppError('INVALID_INPUT', `${key} must be a UUID`);
  }
  return id.toLowerCase();
}

function idParam(request: Request, key: string): string {
  return uuidField(request.params[key], key);
}

function itemsToReturn(value: unknown): CartItem[] {
  if (!Array.isArray(value)) throw new AppError('INVALID_INPUT', 'items must be an array');
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AppError('INVALID_INPUT', 'Each returned item must be an object');
    }
    const body = item as Record<string, unknown>;
    return { productId: uuidField(body.productId, 'productId'), quantity: numberField(body, 'quantity') };
  });
}

const handleError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) return next(error);
  if (error instanceof AppError) {
    if (error.code === 'UNAUTHENTICATED') response.set('WWW-Authenticate', 'Bearer');
    response.status(statusByCode[error.code]).json({ error: error.code, message: error.message });
    return;
  }

  switch (error.status) {
    case 400:
      response.status(400).json({ error: 'INVALID_INPUT', message: 'Malformed request' });
      return;
    case 413:
      response.status(413).json({ error: 'INVALID_INPUT', message: 'Request body is too large' });
      return;
    case 415:
      response.status(415).json({ error: 'INVALID_INPUT', message: 'Unsupported request encoding' });
      return;
    default:
      console.error(error);
      response.status(500).json({ error: 'INTERNAL_ERROR', message: 'Internal server error' });
  }
};

type AuthenticatedHandler = (request: Request, response: Response, user: User) => Promise<void>;

export function createApp({ users, catalog, orders, paymentHistory }: {
  users: Users;
  catalog: Catalog;
  orders: Orders;
  paymentHistory: PaymentHistory;
}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  const authenticated = (handler: AuthenticatedHandler) => async (request: Request, response: Response) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.get('authorization') ?? '');
    if (!match) throw new AppError('UNAUTHENTICATED', 'A bearer token is required');
    await handler(request, response, await users.authenticate(match[1]));
  };

  app.post('/auth/register', async (request, response) => {
    const body = objectBody(request);
    const user = await users.register(stringField(body, 'email'), stringField(body, 'password'), stringField(body, 'region'));
    response.status(201).json(user);
  });

  app.post('/auth/login', async (request, response) => {
    const body = objectBody(request);
    const session = await users.login(stringField(body, 'email'), stringField(body, 'password'));
    response.set('Cache-Control', 'no-store').json(session);
  });

  app.get('/products', async (_request, response) => {
    response.json((await catalog.list()).map(productResponse));
  });

  app.post('/products', authenticated(async (request, response, user) => {
    if (user.role !== 'admin') throw new AppError('FORBIDDEN', 'Admin role required');
    const product = await catalog.create(productInput(objectBody(request)));
    response.status(201).json(productResponse(product));
  }));

  app.get('/cart', authenticated(async (_request, response, user) => {
    const cart = await orders.cart(user);
    response.json(cart.map(item => ({ ...item, product: productResponse(item.product) })));
  }));

  app.put('/cart/items/:productId', authenticated(async (request, response, user) => {
    await orders.setQuantity(user, idParam(request, 'productId'), numberField(objectBody(request), 'quantity'));
    response.status(204).end();
  }));

  app.delete('/cart/items/:productId', authenticated(async (request, response, user) => {
    await orders.setQuantity(user, idParam(request, 'productId'), 0);
    response.status(204).end();
  }));

  app.post('/orders', authenticated(async (request, response, user) => {
    const body = objectBody(request);
    const promoCode = 'promoCode' in body ? stringField(body, 'promoCode') : undefined;
    const order = await orders.checkout(user, deliveryAddress(body.deliveryAddress), promoCode);
    response.location(`/orders/${order.id}`).status(201).json(orderResponse(order));
  }));

  app.get('/orders', authenticated(async (_request, response, user) => {
    response.json((await orders.list(user)).map(orderResponse));
  }));

  app.get('/orders/:orderId', authenticated(async (request, response, user) => {
    response.json(orderResponse(await orders.get(user, idParam(request, 'orderId'))));
  }));

  app.post('/orders/:orderId/pay', authenticated(async (request, response, user) => {
    const body = objectBody(request);
    const amount = 'amountMinorUnits' in body ? numberField(body, 'amountMinorUnits') : undefined;
    const order = await orders.pay(user, idParam(request, 'orderId'), paymentSelection(body), amount);
    response.json(orderResponse(order));
  }));

  app.post('/orders/:orderId/cancel', authenticated(async (request, response, user) => {
    const reason = stringField(objectBody(request), 'reason');
    response.json(orderResponse(await orders.cancel(user, idParam(request, 'orderId'), reason)));
  }));

  app.post('/orders/:orderId/refunds', authenticated(async (request, response, user) => {
    const body = objectBody(request);
    const reason = 'reason' in body ? stringField(body, 'reason') : 'Items returned';
    const { order, refund } = await orders.refundItems(user, idParam(request, 'orderId'), itemsToReturn(body.items), reason);
    response.status(201).json({ order: orderResponse(order), refund });
  }));

  app.post('/orders/:orderId/start-assembly', authenticated(async (request, response, user) => {
    response.json(orderResponse(await orders.startAssembly(user, idParam(request, 'orderId'))));
  }));

  app.post('/orders/:orderId/deliver', authenticated(async (request, response, user) => {
    response.json(orderResponse(await orders.deliver(user, idParam(request, 'orderId'))));
  }));

  app.get('/payments', authenticated(async (_request, response, user) => {
    const payments = await paymentHistory.list(user);
    response.set('Cache-Control', 'no-store').json(payments);
  }));

  app.use((_request, _response, next) => next(new AppError('NOT_FOUND', 'Route not found')));
  app.use(handleError);
  return app;
}
