import express, { ErrorRequestHandler } from 'express';
import { Users } from '../users/application';
import { Actor } from '../users/contracts';
import { Catalog } from '../catalog/application';
import { Orders } from '../orders/application';
import { Failure } from '../shared/errors';
import { paymentChoice } from './payment-choice';
import { ListPayments } from '../payments/list-payments';

export function appFor(users: Users, catalog: Catalog, orders: Orders, listPayments: ListPayments) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.post('/auth/register', async (req, res) => {
    res.status(201).json(await users.register(req.body?.email, req.body?.password, req.body?.region));
  });
  app.post('/auth/login', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await users.login(req.body?.email, req.body?.password));
  });
  app.get('/catalog', async (_req, res) => { res.json(await catalog.list()); });

  const member = express.Router();
  member.use(async (req, res, next) => {
    const match = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') ?? '');
    if (!match) throw new Failure('unauthorized', 'Требуется Bearer-токен');
    res.locals.actor = await users.authenticate(match[1]);
    res.set('Cache-Control', 'no-store');
    next();
  });
  member.get('/cart', async (_req, res) => { res.json(await orders.cart(res.locals.actor.id)); });
  member.put('/cart/items/:id', async (req, res) => {
    await orders.setItem(res.locals.actor.id, req.params.id, req.body?.quantity);
    res.sendStatus(204);
  });
  member.delete('/cart/items/:id', async (req, res) => {
    await orders.removeItem(res.locals.actor.id, req.params.id);
    res.sendStatus(204);
  });
  member.post('/orders', async (req, res) => {
    res.status(201).json(await orders.checkout(res.locals.actor, req.body?.deliveryAddress, req.body?.promoCode));
  });
  member.get('/orders', async (_req, res) => {
    const actor: Actor = res.locals.actor;
    res.json(await orders.list(actor));
  });
  member.post('/orders/:id/pay', async (req, res) => {
    res.json(await orders.pay(res.locals.actor, req.params.id, paymentChoice(req.body),
      req.body?.amountKopecks, req.get('Idempotency-Key')));
  });
  member.post('/orders/:id/refunds', async (req, res) => {
    res.json(await orders.refundItems(res.locals.actor, req.params.id, req.body?.items, req.body?.reason,
      req.get('Idempotency-Key')));
  });
  member.post('/orders/:id/cancel', async (req, res) => {
    res.json(await orders.cancel(res.locals.actor, req.params.id, req.body?.reason));
  });
  member.post('/orders/:id/start-assembly', async (req, res) => {
    res.json(await orders.startAssembly(res.locals.actor, req.params.id));
  });
  member.post('/orders/:id/deliver', async (req, res) => {
    res.json(await orders.deliver(res.locals.actor, req.params.id));
  });
  member.get('/payments', async (_req, res) => {
    res.json(await listPayments.execute(res.locals.actor));
  });
  app.use(member);
  app.use((_req, res) => { res.status(404).json({ error: 'Маршрут не найден' }); });
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof Failure) {
      const codes = { invalid: 400, unauthorized: 401, forbidden: 403, missing: 404, conflict: 409, declined: 402 };
      res.status(codes[error.kind]).json({ error: error.message });
    } else if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      res.status(error.status).json({ error: 'Проверьте размер и формат JSON' });
    } else {
      res.status(500).json({ error: 'Внутренняя ошибка сервиса' });
    }
  };
  app.use(errors);
  return app;
}
