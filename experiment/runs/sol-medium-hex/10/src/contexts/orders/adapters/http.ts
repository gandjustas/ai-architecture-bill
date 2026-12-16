import { Router } from 'express';
import type { RequestHandler } from 'express';
import { bodyObject } from '../../../http/body.js';
import { actor, requireRole } from '../../../http/security.js';
import { AppError } from '../../../shared/errors.js';
import { uuid } from '../../../shared/values.js';
import type { OrderPayment } from '../application/ports.js';
import type { CartUseCases, OrderUseCases } from '../application/use-cases.js';
import { capturedAmountMinor, paidAmountMinor } from '../domain/order.js';
import type { Order } from '../domain/order.js';

export function cartRouter(carts: CartUseCases, authenticated: RequestHandler): Router {
  const router = Router();
  router.use(authenticated, requireRole('buyer'));

  router.get('/', async (_request, response) => {
    response.json(await carts.get(actor(response).id));
  });

  router.put('/items/:productId', async (request, response) => {
    const { quantity } = bodyObject(request.body);
    await carts.setItem(actor(response).id, uuid(request.params.productId), quantity);
    response.status(204).end();
  });

  router.delete('/items/:productId', async (request, response) => {
    await carts.setItem(actor(response).id, uuid(request.params.productId), 0);
    response.status(204).end();
  });

  return router;
}

function orderJson(order: Order) {
  const payment = order.payments.length === 1 ? order.payments[0] : undefined;
  const paidMinor = paidAmountMinor(order);
  const result = {
    ...order,
    paidMinor,
    remainingMinor: order.status === 'pending' ? order.totalMinor - capturedAmountMinor(order) : 0,
    paymentMethod: payment?.method ?? null,
    paymentReference: payment?.paymentReference ?? null,
    refundReference: payment?.refundReference ?? null,
  };
  if (order.currency !== 'RUB') {
    return result;
  }
  return {
    ...result,
    totalKopecks: order.totalMinor,
    items: order.items.map(item => ({ ...item, unitPriceKopecks: item.unitPriceMinor })),
  };
}

function paymentFromBody(body: Record<string, unknown>): OrderPayment {
  const { method = 'card', cardToken, approvalToken } = body;
  switch (method) {
    case 'card':
      if (typeof cardToken !== 'string') {
        throw new AppError('INVALID_INPUT', 'Provide a card token');
      }
      return { method, cardToken };
    case 'paypal':
      if (typeof approvalToken !== 'string') {
        throw new AppError('INVALID_INPUT', 'Provide a PayPal approval token');
      }
      return { method, approvalToken };
    default:
      throw new AppError('INVALID_INPUT', 'Payment method must be card or paypal');
  }
}

export function ordersRouter(orders: OrderUseCases, authenticated: RequestHandler): Router {
  const router = Router();
  router.use(authenticated);
  const buyerOnly = requireRole('buyer');

  router.get('/', async (_request, response) => {
    response.json((await orders.list(actor(response))).map(orderJson));
  });

  router.get('/notifications', buyerOnly, async (_request, response) => {
    response.json(await orders.listNotifications(actor(response).id));
  });

  router.get('/:orderId', async (request, response) => {
    response.json(orderJson(await orders.get(uuid(request.params.orderId), actor(response))));
  });

  router.post('/', buyerOnly, async (request, response) => {
    const { shippingAddress, promoCode } = bodyObject(request.body);
    response.status(201).json(orderJson(await orders.checkout(actor(response).id, shippingAddress, promoCode)));
  });

  router.post('/:orderId/pay', buyerOnly, async (request, response) => {
    const body = bodyObject(request.body);
    const payment = paymentFromBody(body);
    const key = request.get('Idempotency-Key');
    const order = await orders.pay(
      uuid(request.params.orderId), actor(response).id, payment, body.amountMinor,
      key === undefined ? undefined : uuid(key),
    );
    response.json(orderJson(order));
  });

  router.post('/:orderId/cancel', async (request, response) => {
    const reason: unknown = request.body?.reason;
    response.json(orderJson(await orders.cancel(uuid(request.params.orderId), actor(response), reason)));
  });

  router.post('/:orderId/returns', async (request, response) => {
    const { items, reason } = bodyObject(request.body);
    const key = request.get('Idempotency-Key');
    const record = await orders.returnItems(
      uuid(request.params.orderId), actor(response), items, reason, key === undefined ? undefined : uuid(key),
    );
    response.status(201).json(record);
  });

  router.post('/:orderId/start-assembly', async (request, response) => {
    response.json(orderJson(await orders.startAssembly(uuid(request.params.orderId), actor(response))));
  });

  router.post('/:orderId/deliver', async (request, response) => {
    response.json(orderJson(await orders.deliver(uuid(request.params.orderId), actor(response))));
  });

  return router;
}
