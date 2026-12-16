import express, { Request, Response, NextFunction } from 'express';
import { pool } from './db';
import { hashPassword, checkPassword, makeToken, requireAuth, requireAdmin } from './auth';
import { chargeCard, refundCard, payPalCreatePayment, payPalExecutePayment, payPalRefund } from './payments';
import { sendNotification } from './notifications';
import { calcDiscount } from './discount';

const app = express();
app.use(express.json());

const CURRENCIES = ['RUB', 'USD', 'EUR'];
const ROLES = ['buyer', 'admin', 'manager', 'support'];
// Минимальная сумма оплаты: 100 RUB / 2 USD / 2 EUR (в минорных единицах).
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

function wrap(handler: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

function fail(status: number, message: string): never {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  throw err;
}

// Заказ, который владелец может оплатить: существует, принадлежит ему, ещё не оплачен
// и проходит минимальную сумму оплаты (100 RUB / 2 USD / 2 EUR).
async function getOwnPayableOrder(orderIdParam: unknown, userId: number) {
  const orderId = Number(Array.isArray(orderIdParam) ? orderIdParam[0] : orderIdParam);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order || order.user_id !== userId) fail(404, 'order not found');
  if (order.status !== 'new') fail(400, 'order is not awaiting payment');
  const min = MIN_PAYMENT[order.currency] ?? 0;
  if (order.total_cents < min) {
    fail(400, `order total is below the minimum payment (${min} ${order.currency})`);
  }
  return order;
}

// --- Пользователи ---

app.post('/register', wrap(async (req, res) => {
  const { email, password, role } = req.body || {};
  if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) {
    fail(400, 'email and password are required');
  }
  if (role !== undefined && !ROLES.includes(role)) {
    fail(400, `role must be one of: ${ROLES.join(', ')}`);
  }
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role',
      [email, hashPassword(password), role ?? 'buyer'],
    );
    res.status(201).json({ user: rows[0], token: makeToken(rows[0]) });
  } catch (err: any) {
    if (err.code === '23505') fail(409, 'email is already registered');
    throw err;
  }
}));

app.post('/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email ?? '']);
  const user = rows[0];
  if (!user || !checkPassword(String(password ?? ''), user.password_hash)) {
    fail(401, 'invalid email or password');
  }
  res.json({ token: makeToken(user) });
}));

// --- Каталог ---

app.get('/products', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT id, name, price_cents, currency, stock FROM products ORDER BY id');
  res.json(rows);
}));

app.post('/products', requireAdmin, wrap(async (req, res) => {
  const { name, price_cents, stock } = req.body || {};
  const currency = req.body?.currency ?? 'RUB';
  if (
    typeof name !== 'string' || !name ||
    !Number.isInteger(price_cents) || price_cents < 0 ||
    !Number.isInteger(stock) || stock < 0 ||
    !CURRENCIES.includes(currency)
  ) {
    fail(400, 'name, price_cents (integer, minor units), stock and currency (RUB/USD/EUR) are required');
  }
  const { rows } = await pool.query(
    'INSERT INTO products (name, price_cents, currency, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, price_cents, currency, stock',
    [name, price_cents, currency, stock],
  );
  res.status(201).json(rows[0]);
}));

// --- Корзина ---

async function getCart(userId: number) {
  const { rows } = await pool.query(
    `SELECT ci.product_id, p.name, p.price_cents, p.currency, ci.qty, p.price_cents * ci.qty AS item_total_cents
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.product_id`,
    [userId],
  );
  const totalsMap = new Map<string, number>();
  for (const row of rows) {
    totalsMap.set(row.currency, (totalsMap.get(row.currency) ?? 0) + Number(row.item_total_cents));
  }
  const totals = [...totalsMap.entries()]
    .map(([currency, total_cents]) => ({ currency, total_cents }))
    .sort((a, b) => (a.currency < b.currency ? -1 : 1));
  // одна валюта (или пустая корзина) — можно показать один итог; смешанная — нельзя
  const total_cents = totals.length <= 1 ? totals.reduce((sum, t) => sum + t.total_cents, 0) : null;
  return { items: rows, total_cents, totals };
}

app.get('/cart', requireAuth, wrap(async (req, res) => {
  res.json(await getCart(req.user!.id));
}));

app.post('/cart/items', requireAuth, wrap(async (req, res) => {
  const userId = req.user!.id;
  const { product_id, qty } = req.body || {};
  if (!Number.isInteger(product_id) || !Number.isInteger(qty) || qty < 1) {
    fail(400, 'product_id and qty (positive integer) are required');
  }
  const { rows: product } = await pool.query('SELECT stock FROM products WHERE id = $1', [product_id]);
  if (!product[0]) fail(404, 'product not found');
  const { rows: existing } = await pool.query(
    'SELECT qty FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, product_id],
  );
  const newQty = (existing[0] ? existing[0].qty : 0) + qty;
  if (newQty > product[0].stock) fail(400, 'not enough stock');
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET qty = EXCLUDED.qty`,
    [userId, product_id, newQty],
  );
  res.json(await getCart(userId));
}));

app.delete('/cart/items/:productId', requireAuth, wrap(async (req, res) => {
  const productId = Number(req.params.productId);
  if (!Number.isInteger(productId)) fail(400, 'invalid product id');
  await pool.query(
    'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [req.user!.id, productId],
  );
  res.json({ ok: true });
}));

// --- Заказы ---

app.post('/orders', requireAuth, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: cart } = await client.query(
      `SELECT ci.product_id, ci.qty, p.name, p.price_cents, p.currency, p.stock
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY ci.product_id
       FOR UPDATE OF p`,
      [req.user!.id],
    );
    if (cart.length === 0) fail(400, 'cart is empty');
    for (const item of cart) {
      if (item.stock < item.qty) fail(400, `not enough stock for product ${item.product_id}`);
    }
    // заказ целиком идёт в одной валюте
    const currency = cart[0].currency;
    if (cart.some((item: any) => item.currency !== currency)) {
      fail(400, 'cannot mix currencies in one order');
    }
    const promo = req.body?.promo_code;
    if (promo !== undefined && promo !== 'SALE20') fail(400, 'unknown promo code');
    const subtotal_cents = cart.reduce((sum, item) => sum + item.qty * item.price_cents, 0);
    const discount_cents = calcDiscount(subtotal_cents, currency, promo);
    const total_cents = subtotal_cents - discount_cents;
    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (user_id, status, total_cents, discount_cents, promo_code, currency)
       VALUES ($1, 'new', $2, $3, $4, $5)
       RETURNING id, user_id, status, total_cents, discount_cents, promo_code, currency, created_at`,
      [req.user!.id, total_cents, discount_cents, promo ?? null, currency],
    );
    const order = orderRows[0];
    for (const item of cart) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, qty, price_cents) VALUES ($1, $2, $3, $4)',
        [order.id, item.product_id, item.qty, item.price_cents],
      );
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [item.qty, item.product_id]);
    }
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    await client.query('COMMIT');
    res.status(201).json({
      ...order,
      items: cart.map(({ product_id, qty, price_cents }) => ({ product_id, qty, price_cents })),
      subtotal_cents,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.get('/orders', requireAuth, wrap(async (req, res) => {
  const user = req.user!;
  // все заказы видят администратор и менеджер, остальные — только свои
  const seesAll = user.role === 'admin' || user.role === 'manager';
  const { rows: orders } = await pool.query(
    `SELECT id, user_id, status, total_cents, discount_cents, promo_code, currency, packing_started, created_at
     FROM orders${seesAll ? '' : ' WHERE user_id = $1'}
     ORDER BY id`,
    seesAll ? [] : [user.id],
  );
  for (const order of orders) {
    const { rows: items } = await pool.query(
      'SELECT product_id, qty, price_cents FROM order_items WHERE order_id = $1 ORDER BY id',
      [order.id],
    );
    order.items = items;
    const { rows: refunds } = await pool.query(
      'SELECT provider, amount_cents, currency, reason FROM refunds WHERE order_id = $1 ORDER BY id',
      [order.id],
    );
    order.refunds = refunds;
  }
  res.json(orders);
}));

// Платежи: их видит поддержка (и администратор). Делать возвраты поддержка не может.
app.get('/payments', requireAuth, wrap(async (req, res) => {
  const user = req.user!;
  if (user.role !== 'support' && user.role !== 'admin') fail(403, 'support or admin only');
  const { rows } = await pool.query(
    `SELECT id AS order_id, user_id, payment_method AS provider, payment_ref,
            total_cents AS amount_cents, currency, status AS order_status, created_at
     FROM orders
     WHERE payment_method IS NOT NULL
     ORDER BY id`,
  );
  for (const payment of rows) {
    const { rows: refunds } = await pool.query(
      'SELECT provider, amount_cents, currency, reason FROM refunds WHERE order_id = $1 ORDER BY id',
      [payment.order_id],
    );
    payment.refunds = refunds;
  }
  res.json(rows);
}));

// Оплата картой — покупатель выбрал карту: одно обращение к карточному шлюзу.
// Запоминаем провайдера и ссылку на транзакцию — по ним потом делается возврат.
app.post('/orders/:id/pay', requireAuth, wrap(async (req, res) => {
  const order = await getOwnPayableOrder(req.params.id, req.user!.id);
  const charge = chargeCard(req.body?.card_number ?? '', order.total_cents, order.currency);
  await pool.query(
    "UPDATE orders SET status = 'paid', payment_method = 'card', payment_ref = $2 WHERE id = $1",
    [order.id, charge.transaction_id],
  );
  res.json({ ...order, status: 'paid' });
}));

// Оплата через PayPal — способ с другим API: сначала создаём платёж и отдаём
// покупателю ссылку для одобрения, после одобрения подтверждаем платёж (execute),
// и только тогда заказ становится оплаченным.
app.post('/orders/:id/paypal', requireAuth, wrap(async (req, res) => {
  const order = await getOwnPayableOrder(req.params.id, req.user!.id);
  const payment = payPalCreatePayment(order.id, order.total_cents, order.currency);
  res.status(201).json({ payment_id: payment.id, approval_url: payment.approval_url });
}));

app.post('/orders/:id/paypal/execute', requireAuth, wrap(async (req, res) => {
  const order = await getOwnPayableOrder(req.params.id, req.user!.id);
  const result = payPalExecutePayment(req.body?.payment_id, req.body?.payer_id, order.id);
  await pool.query(
    "UPDATE orders SET status = 'paid', payment_method = 'paypal', payment_ref = $2 WHERE id = $1",
    [order.id, result.payment_id],
  );
  res.json({ ...order, status: 'paid' });
}));

// Администратор отмечает оплаченный заказ доставленным; после доставки отменить его нельзя.
app.post('/orders/:id/deliver', requireAdmin, wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) fail(404, 'order not found');
  if (order.status !== 'paid') fail(400, 'only paid orders can be delivered');
  await pool.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
  res.json({ ...order, status: 'delivered' });
}));

// Этап сборки: менеджер или админ отмечает, что сборка заказа началась.
// После этого заказ нельзя отменить — ни оплаченный, ни неоплаченный.
app.post('/orders/:id/packing', requireAuth, wrap(async (req, res) => {
  const user = req.user!;
  if (user.role !== 'manager' && user.role !== 'admin') fail(403, 'manager or admin only');
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) fail(404, 'order not found');
  if (order.status !== 'new' && order.status !== 'paid') fail(400, 'order cannot be packed');
  if (order.packing_started) fail(400, 'packing already started');
  await pool.query('UPDATE orders SET packing_started = true WHERE id = $1', [orderId]);
  res.json({ ...order, packing_started: true });
}));

// Отмена: работает только до начала сборки. Неоплаченный заказ отменяется без денег,
// оплаченный — с возвратом денег через того же провайдера, которым платили.
// Причина отмены обязательна: она попадает в возврат и в уведомление покупателю.
app.post('/orders/:id/cancel', requireAuth, wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || reason.trim() === '') fail(400, 'cancellation reason is required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = rows[0];
    const user = req.user!;
    // свой заказ может отменить владелец, любой чужой — только администратор
    if (!order || (order.user_id !== user.id && user.role !== 'admin')) fail(404, 'order not found');
    if (order.status !== 'new' && order.status !== 'paid') {
      fail(400, 'order cannot be cancelled');
    }
    // поддержку не подпускаем к деньгам: отмена оплаченного заказа = возврат
    if (order.status === 'paid' && user.role === 'support') {
      fail(403, 'support cannot refund orders');
    }
    // после начала сборки заказ не отменяется ни в каком статусе
    if (order.packing_started) {
      fail(400, 'packing has already started, order cannot be cancelled');
    }
    const { rows: items } = await client.query(
      'SELECT product_id, qty FROM order_items WHERE order_id = $1',
      [orderId],
    );
    for (const item of items) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.qty, item.product_id]);
    }
    let refund: { provider: string; amount_cents: number; currency: string; reason: string } | null = null;
    if (order.status === 'paid') {
      if (order.payment_method === 'card') {
        const r = refundCard(order.payment_ref, order.total_cents, order.currency);
        refund = { provider: 'card', amount_cents: r.amount_cents, currency: r.currency, reason };
      } else if (order.payment_method === 'paypal') {
        const r = payPalRefund(order.payment_ref, order.total_cents, order.currency);
        refund = { provider: 'paypal', amount_cents: r.amount_cents, currency: r.currency, reason };
      } else {
        fail(500, 'paid order has no payment info');
      }
      await client.query(
        'INSERT INTO refunds (order_id, provider, amount_cents, currency, reason) VALUES ($1, $2, $3, $4, $5)',
        [orderId, refund.provider, refund.amount_cents, refund.currency, refund.reason],
      );
    }
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    await client.query('COMMIT');
    sendNotification(
      order.user_id,
      refund
        ? `Заказ №${orderId} отменён (причина: ${reason}). Возврат ${refund.amount_cents} ${refund.currency} через ${refund.provider === 'card' ? 'карточный шлюз' : 'PayPal'}`
        : `Заказ №${orderId} отменён (причина: ${reason})`,
    );
    res.json({ ...order, status: 'cancelled', reason, refund });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// --- Обработка ошибок ---

app.use((err: Error & { status?: number }, req: Request, res: Response, next: NextFunction) => {
  const status = err?.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'internal error' });
});

export { app };
