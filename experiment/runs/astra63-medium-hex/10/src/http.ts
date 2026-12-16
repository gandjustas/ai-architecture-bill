import express, { type ErrorRequestHandler, type Request } from 'express';
import type { Accounts } from './users/api';
import type { Catalog } from './catalog/api';
import type { Orders } from './orders/ports';
import type { PaymentChoice, PaymentHistory } from './payments/api';
import { Failure } from './shared';

function field(req: Request, key: string): string {
  const value: unknown = req.body?.[key];
  if (typeof value !== 'string' || !value || value.includes('\0'))
    throw new Failure('invalid', 'Проверьте поле ' + key);
  return value;
}
function paymentChoice(req: Request): PaymentChoice {
  const method: unknown = req.body?.method;
  if ((method === 'card' || method === undefined) && req.body?.approvalId === undefined)
    return { method: 'card', cardToken: field(req, 'cardToken') };
  if (method === 'paypal' && req.body?.cardToken === undefined)
    return { method: 'paypal', approvalId: field(req, 'approvalId') };
  throw new Failure('invalid', 'Укажите card с cardToken или paypal с approvalId');
}
function uuid(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    throw new Failure('invalid', 'Некорректный UUID');
  return value.toLowerCase();
}

const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof Failure) {
    const codes = { invalid: 400, unauthorized: 401, forbidden: 403, missing: 404, conflict: 409, declined: 402 };
    res.status(codes[error.kind]).json({ error: error.message });
  } else if ([400, 413, 415].includes(error?.status)) {
    res.status(error.status).json({ error: 'Проверьте тело запроса' });
  } else {
    console.error(error?.name, error?.code);
    res.status(500).json({ error: 'Внутренняя ошибка' });
  }
};

export function createApp(accounts: Accounts, catalog: Catalog, orders: Orders, history: PaymentHistory) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  const actor = (req: Request) => accounts.authenticate(
    /^Bearer ([a-f0-9]{64})$/i.exec(req.get('authorization') ?? '')?.[1] ?? '');

  app.post('/register', async (req, res) => {
    res.status(201).json(await accounts.register(field(req,'email'), field(req,'password'), field(req,'region')));
  });
  app.post('/login', async (req, res) => {
    res.set('Cache-Control','no-store').json(await accounts.login(field(req,'email'), field(req,'password')));
  });
  app.get('/products', async (_req, res) => {
    res.json(await catalog.list());
  });
  app.post('/products', async (req, res) => {
    res.status(201).json(await catalog.create(await actor(req), {
      name: field(req,'name'), price: req.body.price, stock: req.body.stock,
      currency: req.body.currency === undefined ? 'RUB' : req.body.currency
    }));
  });
  app.get('/cart', async (req, res) => {
    res.json(await orders.cart(await actor(req)));
  });
  app.put('/cart/:id', async (req, res) => {
    await orders.change(await actor(req), { productId: uuid(req.params.id), quantity: req.body?.quantity });
    res.sendStatus(204);
  });
  app.get('/orders', async (req, res) => {
    res.json(await orders.list(await actor(req)));
  });
  app.get('/payments', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await history.list(await actor(req)));
  });
  app.post('/orders', async (req, res) => {
    const buyer = await actor(req);
    const promoCode = req.body?.promoCode === undefined ? undefined : field(req, 'promoCode');
    res.status(201).json(await orders.checkout(buyer, req.body?.deliveryAddress, promoCode));
  });
  app.post('/orders/:id/pay', async (req, res) => {
    res.json(await orders.pay(await actor(req), uuid(req.params.id), paymentChoice(req), req.body?.amount));
  });
  app.post('/orders/:id/returns', async (req, res) => {
    const staff = await actor(req);
    const items: unknown = req.body?.items;
    if (!Array.isArray(items)) throw new Failure('invalid', 'Укажите массив items');
    const request = items.map(item => ({ productId: uuid(item?.productId), quantity: item?.quantity }));
    const reason = req.body?.reason === undefined ? 'Возврат товара' : field(req, 'reason');
    res.status(201).json(await orders.returnItems(staff, uuid(req.params.id), request, reason));
  });
  app.post('/orders/:id/cancel', async (req, res) => {
    res.json(await orders.cancel(await actor(req), uuid(req.params.id), field(req, 'reason')));
  });
  app.post('/orders/:id/assembly/start', async (req, res) => {
    res.json(await orders.startAssembly(await actor(req), uuid(req.params.id)));
  });
  app.post('/orders/:id/deliver', async (req, res) => {
    res.json(await orders.deliver(await actor(req), uuid(req.params.id)));
  });
  app.use(errors);
  return app;
}
