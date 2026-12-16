import express, { ErrorRequestHandler, Request, Response } from 'express';
import { Pool } from 'pg';
import { authenticate, login, register, User } from './auth';
import { cancelOrder, changeCart, checkout, deliverOrder, getCart, getOrder, listOrders, listPayments, payOrder, returnOrderItems, salePromoCode, startAssembly, startPayPalCheckout } from './commerce';
import { parseDeliveryAddress } from './delivery';
import { bodyOf, HttpError, integer, uuid } from './http';
import { isCurrency } from './money';
import { PaymentRequest } from './payments';

type ProtectedHandler = (req: Request, res: Response, user: User) => Promise<void>;

function parsePaymentAmount(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, 'amountCents must be a positive safe integer');
  }
  return value;
}

function parseIdempotencyKey(req: Request): string | undefined {
  const key = req.get('Idempotency-Key');
  if (key !== undefined && (!key.trim() || key.length > 200)) {
    throw new HttpError(400, 'Idempotency-Key must contain between 1 and 200 characters');
  }
  return key;
}

function parseReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason || reason.includes('\0') || [...reason].length > 500) {
    throw new HttpError(400, 'Reason must contain between 1 and 500 characters');
  }
  return reason;
}

function parseReturnItems(input: unknown): Map<string, number> {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'Return items are required');
  const items = new Map<string, number>();
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Invalid return item');
    const productId = uuid(item.productId).toLowerCase();
    if (items.has(productId)) throw new HttpError(400, 'Each return product must be listed once');
    items.set(productId, integer(item.quantity, 1, 'quantity'));
  }
  return items;
}

function parsePayment(req: Request): PaymentRequest {
  const { method, cardToken, checkoutId, amountCents } = bodyOf(req);
  const amount = parsePaymentAmount(amountCents);
  if (method === 'paypal') return { method, checkoutId: uuid(checkoutId).toLowerCase(), amountCents: amount };
  if (method !== undefined && method !== 'card') throw new HttpError(400, 'method must be card or paypal');
  if (typeof cardToken !== 'string' || !cardToken.trim()) throw new HttpError(400, 'cardToken is required');
  return { method: 'card', cardToken, amountCents: amount, idempotencyKey: parseIdempotencyKey(req) };
}

export function createApp(pool: Pool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  function authorize(handler: ProtectedHandler, ...roles: User['role'][]) {
    return async (req: Request, res: Response) => {
      const user = await authenticate(pool, req);
      if (!roles.includes(user.role)) throw new HttpError(403, 'Insufficient permissions');
      await handler(req, res, user);
    };
  }

  app.post('/auth/register', async (req, res) => {
    res.status(201).json(await register(pool, req));
  });

  app.post('/auth/login', async (req, res) => {
    res.json(await login(pool, req));
  });

  app.get('/products', async (_req, res) => {
    const { rows } = await pool.query('SELECT id, name, price_cents AS "priceCents", currency, stock FROM products ORDER BY name, id');
    res.json(rows);
  });

  app.post('/products', authorize(async (req, res) => {
    const body = bodyOf(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 200) throw new HttpError(400, 'Product name must be between 1 and 200 characters');
    if (name.includes('\0')) throw new HttpError(400, 'Invalid product name');
    const price = integer(body.priceCents, 0, 'priceCents');
    const stock = integer(body.stock, 0, 'stock');
    const currency = body.currency === undefined ? 'RUB' : body.currency;
    if (!isCurrency(currency)) throw new HttpError(400, 'currency must be RUB, USD or EUR');
    const { rows: [product] } = await pool.query(`
      INSERT INTO products (name, price_cents, currency, stock) VALUES ($1, $2, $3, $4)
      RETURNING id, name, price_cents AS "priceCents", currency, stock
    `, [name, price, currency, stock]);
    res.status(201).json(product);
  }, 'admin'));

  app.get('/cart', authorize(async (_req, res, user) => {
    res.json(await getCart(pool, user.id));
  }, 'customer'));

  app.put('/cart/items/:productId', authorize(async (req, res, user) => {
    const quantity = integer(bodyOf(req).quantity, 1, 'quantity');
    await changeCart(pool, user.id, uuid(req.params.productId), quantity);
    res.sendStatus(204);
  }, 'customer'));

  app.delete('/cart/items/:productId', authorize(async (req, res, user) => {
    await changeCart(pool, user.id, uuid(req.params.productId), 0);
    res.sendStatus(204);
  }, 'customer'));

  app.post('/orders', authorize(async (req, res, user) => {
    const body = bodyOf(req);
    const promoCode = body.promoCode;
    if (promoCode !== undefined && promoCode !== salePromoCode) throw new HttpError(400, 'Unknown promo code');
    res.status(201).json(await checkout(pool, user.id, parseDeliveryAddress(body.deliveryAddress), promoCode));
  }, 'customer'));

  app.get('/orders', authorize(async (_req, res, user) => {
    res.json(await listOrders(pool, user));
  }, 'customer', 'manager', 'admin'));

  app.get('/orders/:orderId', authorize(async (req, res, user) => {
    res.json(await getOrder(pool, uuid(req.params.orderId), user));
  }, 'customer', 'manager', 'admin'));

  app.get('/payments', authorize(async (_req, res, user) => {
    res.json(await listPayments(pool, user.region));
  }, 'support', 'admin'));

  app.post('/orders/:orderId/paypal/checkout', authorize(async (req, res, user) => {
    const body = req.body === undefined ? {} : bodyOf(req);
    res.json(await startPayPalCheckout(pool, user.id, uuid(req.params.orderId), parsePaymentAmount(body.amountCents)));
  }, 'customer'));

  app.post('/orders/:orderId/pay', authorize(async (req, res, user) => {
    const payment = parsePayment(req);
    res.json(await payOrder(pool, user.id, uuid(req.params.orderId), payment));
  }, 'customer'));

  app.post('/orders/:orderId/cancel', authorize(async (req, res, user) => {
    const reason = parseReason(bodyOf(req).reason);
    res.json(await cancelOrder(pool, user, uuid(req.params.orderId), reason));
  }, 'customer', 'manager', 'admin'));

  app.post('/orders/:orderId/returns', authorize(async (req, res, user) => {
    const body = bodyOf(req);
    const reason = body.reason === undefined ? 'Возврат позиций заказа' : parseReason(body.reason);
    const items = parseReturnItems(body.items);
    res.json(await returnOrderItems(pool, user, uuid(req.params.orderId), items, reason, parseIdempotencyKey(req)));
  }, 'manager', 'admin'));

  app.post('/orders/:orderId/start-assembly', authorize(async (req, res, user) => {
    res.json(await startAssembly(pool, uuid(req.params.orderId), user));
  }, 'admin'));

  app.post('/orders/:orderId/deliver', authorize(async (req, res, user) => {
    res.json(await deliverOrder(pool, uuid(req.params.orderId), user));
  }, 'admin'));

  app.use((_req, _res, next) => next(new HttpError(404, 'Route not found')));
  const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if (error.type === 'entity.parse.failed' || error instanceof URIError) {
      res.status(400).json({ error: 'Invalid request' });
    } else if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large' });
    } else if (error.status === 415) {
      res.status(415).json({ error: 'Unsupported request encoding' });
    } else {
      console.error(error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
  app.use(errorHandler);
  return app;
}
