import express, { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TokenService, currentUser, requireAuth } from './auth';
import { ROLES, permissionsOf, requirePermission } from './permissions';
import { deliveryAddressSchema, listRegions, regionCodeSchema } from './regions';
import { badRequest, errorHandler, notFound } from './errors';
import { cardExpired, luhnValid } from './payment/gateway';
import type { StubPayPalClient } from './payment/paypal';
import type { PaymentProviders } from './payment/providers';
import { getCart, removeCartItem, setCartItem, clearCart } from './services/cart';
import type { Notifier } from './notifications/notifier';
import { cancelOrder, markDelivered, startAssembly } from './services/fulfillment';
import { refundItems, retryItemRefund } from './services/item-refunds';
import { listNotifications } from './services/notifications';
import { getOrder, listOrders, placeOrder } from './services/orders';
import { capturePayPal, payWithCard, startPayPalCheckout } from './services/payments';
import { listAllPayments, listOrderPayments } from './services/payment-records';
import { createProduct, getProduct, listProducts, updateProduct } from './services/products';
import { authenticate, getUser, listUsers, registerUser, setUserRegion, setUserRole } from './services/users';
import { currencySchema, minorAmountSchema } from './money';
import { parseId } from './validation';

export interface AppDeps {
  pool: Pool;
  tokens: TokenService;
  payments: PaymentProviders;
  notifier: Notifier;
  /** When PayPal is the stub, exposes a page that plays the buyer approving on PayPal. */
  paypalSandbox?: StubPayPalClient;
}

const credentialsSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email()),
  password: z.string().min(8).max(128),
});

/** Registration: a customer may give their region. */
const registrationSchema = credentialsSchema.extend({
  region: regionCodeSchema.optional(),
});

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
});

const productCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  /** Price in minor units (kopecks, cents) of `currency`. */
  priceMinor: minorAmountSchema,
  currency: currencySchema.optional(),
  stock: z.number().int().nonnegative().max(2_147_483_647),
});

const productPatchSchema = productCreateSchema
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'Nothing to update' });

const cartItemSchema = z.object({
  quantity: z.number().int().positive().max(10_000),
});

const cardSchema = z.object({
  number: z
    .string()
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\d{12,19}$/, 'Card number must contain 12-19 digits')),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().regex(/^\d{3,4}$/, 'CVC must contain 3-4 digits'),
  holder: z.string().trim().max(100).optional(),
});

const urlSchema = z.url({ protocol: /^https?$/ }).max(2000);

/**
 * The buyer picks the payment method. For backward compatibility a body with only
 * `card` (the original API) is treated as a card payment.
 */
/** A part of the order total; omitted means "everything still to be paid". */
const paymentAmountSchema = minorAmountSchema.positive().optional();

const paySchema = z.preprocess(
  (body) =>
    body && typeof body === 'object' && !('method' in body) && 'card' in body ? { ...body, method: 'card' } : body,
  z.discriminatedUnion('method', [
    z.object({ method: z.literal('card'), card: cardSchema, amountMinor: paymentAmountSchema }),
    z.object({
      method: z.literal('paypal'),
      amountMinor: paymentAmountSchema,
      returnUrl: urlSchema.optional(),
      cancelUrl: urlSchema.optional(),
    }),
  ]),
);

/** Checkout: the delivery address is required; the customer may enter a promo code. */
const checkoutSchema = z.object({
  deliveryAddress: deliveryAddressSchema,
  promoCode: z.string().max(50).nullish(),
});

/** Whoever cancels an order must say why; the reason goes to the refund and the customer. */
const cancelSchema = z.object({
  reason: z.string().trim().min(1, 'A cancellation reason is required').max(500),
});

/** Refund of part of an order's items: which products, how many units, and why. */
const itemRefundSchema = z.object({
  items: z
    .array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().positive().max(10_000) }))
    .min(1)
    .max(100),
  reason: z.string().trim().min(1, 'A refund reason is required').max(500),
});

const orderStatusSchema = z.enum(['pending', 'paid', 'delivered', 'cancelled']).optional();

const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  currency: currencySchema.optional(),
  inStock: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export function createApp({ pool, tokens, payments, notifier, paypalSandbox }: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const auth = requireAuth(tokens, pool);

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });

  // --- Auth ---
  const authRouter = Router();
  authRouter.post('/register', async (req, res) => {
    const { email, password, region } = registrationSchema.parse(req.body);
    const user = await registerUser(pool, email, password, 'customer', region ?? null);
    res.status(201).json({ user, token: tokens.sign(user) });
  });
  authRouter.post('/login', async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const user = await authenticate(pool, email, password);
    res.json({ user, token: tokens.sign(user) });
  });
  authRouter.get('/me', auth, async (req, res) => {
    const user = await getUser(pool, currentUser(req).id);
    res.json({ user, permissions: permissionsOf(currentUser(req).role) });
  });
  app.use('/auth', authRouter);

  // --- Regions (reference data) ---
  app.get('/regions', async (_req, res) => {
    res.json({ regions: await listRegions(pool) });
  });

  // --- Users (admin) ---
  const usersRouter = Router();
  usersRouter.use(auth, requirePermission('users:manage'));
  usersRouter.get('/', async (_req, res) => {
    res.json({ users: await listUsers(pool) });
  });
  usersRouter.patch('/:id/role', async (req, res) => {
    const id = parseId(req.params.id);
    const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
    if (id === currentUser(req).id && !permissionsOf(role).includes('users:manage')) {
      throw badRequest('Administrators cannot take away their own right to manage users');
    }
    const user = await setUserRole(pool, id, role);
    if (!user) throw notFound('User not found');
    res.json({ user });
  });
  usersRouter.patch('/:id/region', async (req, res) => {
    const id = parseId(req.params.id);
    const { region } = z.object({ region: regionCodeSchema.nullable() }).parse(req.body);
    const user = await setUserRegion(pool, id, region);
    if (!user) throw notFound('User not found');
    res.json({ user });
  });
  app.use('/users', usersRouter);

  // --- Products ---
  const productsRouter = Router();
  productsRouter.get('/', async (req, res) => {
    const q = paginationSchema.parse(req.query);
    res.json({ products: await listProducts(pool, q) });
  });
  productsRouter.get('/:id', async (req, res) => {
    const product = await getProduct(pool, parseId(req.params.id));
    if (!product) throw notFound('Product not found');
    res.json({ product });
  });
  productsRouter.post('/', auth, requirePermission('products:manage'), async (req, res) => {
    const product = await createProduct(pool, productCreateSchema.parse(req.body));
    res.status(201).json({ product });
  });
  productsRouter.patch('/:id', auth, requirePermission('products:manage'), async (req, res) => {
    const id = parseId(req.params.id);
    const product = await updateProduct(pool, id, productPatchSchema.parse(req.body));
    if (!product) throw notFound('Product not found');
    res.json({ product });
  });
  app.use('/products', productsRouter);

  // --- Cart ---
  const cartRouter = Router();
  cartRouter.use(auth);
  cartRouter.get('/', async (req, res) => {
    const promoCode = z.string().max(50).optional().parse(req.query.promoCode);
    res.json({ cart: await getCart(pool, currentUser(req).id, promoCode) });
  });
  cartRouter.put('/items/:productId', async (req, res) => {
    const productId = parseId(req.params.productId, 'productId');
    const { quantity } = cartItemSchema.parse(req.body);
    await setCartItem(pool, currentUser(req).id, productId, quantity);
    res.json({ cart: await getCart(pool, currentUser(req).id) });
  });
  cartRouter.delete('/items/:productId', async (req, res) => {
    const productId = parseId(req.params.productId, 'productId');
    const removed = await removeCartItem(pool, currentUser(req).id, productId);
    if (!removed) throw notFound('Product is not in the cart');
    res.json({ cart: await getCart(pool, currentUser(req).id) });
  });
  cartRouter.delete('/', async (req, res) => {
    await clearCart(pool, currentUser(req).id);
    res.json({ cart: await getCart(pool, currentUser(req).id) });
  });
  app.use('/cart', cartRouter);

  // --- Orders ---
  const ordersRouter = Router();
  ordersRouter.use(auth);
  ordersRouter.post('/', async (req, res) => {
    const { deliveryAddress, promoCode } = checkoutSchema.parse(req.body ?? {});
    const order = await placeOrder(pool, currentUser(req), deliveryAddress, promoCode);
    res.status(201).json({ order });
  });
  ordersRouter.get('/', async (req, res) => {
    const status = orderStatusSchema.parse(req.query.status);
    const currency = currencySchema.optional().parse(req.query.currency);
    res.json({ orders: await listOrders(pool, currentUser(req), { status, currency }) });
  });
  ordersRouter.get('/:id', async (req, res) => {
    res.json({ order: await getOrder(pool, currentUser(req), parseId(req.params.id)) });
  });
  ordersRouter.post('/:id/pay', async (req, res) => {
    const id = parseId(req.params.id);
    const body = paySchema.parse(req.body);
    if (body.method === 'card') {
      const { card } = body;
      if (!luhnValid(card.number)) throw badRequest('Invalid card number');
      if (cardExpired(card.expMonth, card.expYear)) throw badRequest('Card is expired');
      res.json(await payWithCard(pool, payments, currentUser(req), id, card, body.amountMinor));
      return;
    }
    // PayPal: the buyer must approve the payment on PayPal, then call /paypal/capture.
    const { order, payment, created } = await startPayPalCheckout(
      pool,
      payments,
      currentUser(req),
      id,
      { returnUrl: body.returnUrl, cancelUrl: body.cancelUrl },
      body.amountMinor,
    );
    res.status(created ? 201 : 200).json({
      order,
      payment,
      action: { type: 'redirect', url: payment.approveUrl, then: `POST /orders/${id}/paypal/capture` },
    });
  });
  ordersRouter.get('/:id/payments', async (req, res) => {
    res.json(await listOrderPayments(pool, currentUser(req), parseId(req.params.id)));
  });
  ordersRouter.post('/:id/paypal/capture', async (req, res) => {
    res.json(await capturePayPal(pool, payments, currentUser(req), parseId(req.params.id)));
  });
  ordersRouter.post('/:id/cancel', async (req, res) => {
    const { reason } = cancelSchema.parse(req.body ?? {});
    res.json(await cancelOrder({ pool, payments, notifier }, currentUser(req), parseId(req.params.id), reason));
  });
  ordersRouter.post('/:id/item-refunds', async (req, res) => {
    const { items, reason } = itemRefundSchema.parse(req.body ?? {});
    const result = await refundItems({ pool, payments, notifier }, currentUser(req), parseId(req.params.id), items, reason);
    res.status(201).json(result);
  });
  ordersRouter.post('/:id/item-refunds/:refundId/retry', async (req, res) => {
    const result = await retryItemRefund(
      { pool, payments, notifier },
      currentUser(req),
      parseId(req.params.id),
      parseId(req.params.refundId, 'refundId'),
    );
    res.json(result);
  });
  ordersRouter.post('/:id/assembly/start', requirePermission('orders:assemble'), async (req, res) => {
    res.json({ order: await startAssembly({ pool, payments, notifier }, currentUser(req), parseId(req.params.id)) });
  });
  ordersRouter.post('/:id/deliver', requirePermission('orders:deliver'), async (req, res) => {
    res.json({ order: await markDelivered({ pool, payments, notifier }, currentUser(req), parseId(req.params.id)) });
  });
  app.use('/orders', ordersRouter);

  // --- Payments of the orders of the user's region (support, admin) ---
  app.get('/payments', auth, requirePermission('payments:read:region'), async (req, res) => {
    const filter = z
      .object({
        orderId: z.coerce.number().int().positive().optional(),
        status: z.enum(['pending', 'succeeded', 'declined', 'voided']).optional(),
        method: z.enum(['card', 'paypal']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    res.json({ payments: await listAllPayments(pool, currentUser(req), filter) });
  });

  // --- Notifications sent to the current user ---
  app.get('/notifications', auth, async (req, res) => {
    res.json({ notifications: await listNotifications(pool, currentUser(req).id) });
  });

  if (paypalSandbox) {
    app.get('/paypal-sandbox/checkoutnow', (req, res) => {
      const token = z.string().min(1).parse(req.query.token);
      const payer = z.string().optional().parse(req.query.payer);
      try {
        paypalSandbox.approve(token, payer);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      res.json({ approved: true, token });
    });
  }

  app.use((_req, _res, next) => next(notFound('Route not found')));
  app.use(errorHandler);
  return app;
}
