import express, { Request, Response, NextFunction } from 'express';
import { PoolClient } from 'pg';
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
// Вызывается внутри транзакции: блокирует строку заказа, чтобы платежи не гонялись наперегонки.
async function getOwnPayableOrder(client: PoolClient, orderIdParam: unknown, userId: number) {
  const orderId = Number(Array.isArray(orderIdParam) ? orderIdParam[0] : orderIdParam);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  const order = rows[0];
  if (!order || order.user_id !== userId) fail(404, 'order not found');
  if (order.status !== 'new') fail(400, 'order is not awaiting payment');
  const min = MIN_PAYMENT[order.currency] ?? 0;
  if (order.total_cents < min) {
    fail(400, `order total is below the minimum payment (${min} ${order.currency})`);
  }
  return order;
}

// Сколько уже оплачено успешными платежами по заказу.
async function paidAmountCents(client: PoolClient, orderId: number): Promise<number> {
  const { rows } = await client.query(
    'SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM payments WHERE order_id = $1',
    [orderId],
  );
  return Number(rows[0].paid);
}

// Разбор суммы платежа: по умолчанию гасится весь остаток, переплата запрещена.
function parsePaymentAmount(raw: unknown, remaining: number): number {
  if (raw === undefined) return remaining;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    fail(400, 'amount_cents must be a positive integer');
  }
  if (raw > remaining) fail(400, 'overpayment is not allowed');
  return raw;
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
  let region: string | null = null;
  if (req.body?.region !== undefined) {
    if (typeof req.body.region !== 'string' || req.body.region.trim() === '') {
      fail(400, 'region must be a non-empty string');
    }
    region = req.body.region.trim();
  }
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, email, role, region',
      [email, hashPassword(password), role ?? 'buyer', region],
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
  // регион заказа берётся из адреса доставки, который указывает покупатель
  const deliveryRegion = typeof req.body?.delivery_region === 'string' ? req.body.delivery_region.trim() : '';
  const deliveryAddress = typeof req.body?.delivery_address === 'string' ? req.body.delivery_address.trim() : '';
  if (deliveryRegion === '' || deliveryAddress === '') {
    fail(400, 'delivery_region and delivery_address are required');
  }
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
      `INSERT INTO orders (user_id, status, total_cents, discount_cents, promo_code, currency, delivery_region, delivery_address)
       VALUES ($1, 'new', $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, status, total_cents, discount_cents, promo_code, currency, delivery_region, delivery_address, created_at`,
      [req.user!.id, total_cents, discount_cents, promo ?? null, currency, deliveryRegion, deliveryAddress],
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
  // менеджер и админ видят заказы своего региона, остальные — только свои
  const isRegionalStaff = user.role === 'admin' || user.role === 'manager';
  const { rows: orders } = await pool.query(
    `SELECT id, user_id, status, total_cents, discount_cents, promo_code, currency, packing_started, delivery_region, delivery_address, created_at
     FROM orders ${isRegionalStaff ? 'WHERE delivery_region = $1' : 'WHERE user_id = $1'}
     ORDER BY id`,
    [isRegionalStaff ? (user.region ?? null) : user.id],
  );
  for (const order of orders) {
    const { rows: items } = await pool.query(
      'SELECT product_id, qty, price_cents, refunded_qty FROM order_items WHERE order_id = $1 ORDER BY id',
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
  // поддержка (и админ) видит платежи только по заказам своего региона
  const { rows } = await pool.query(
    `SELECT p.id, p.order_id, o.user_id, p.provider, p.payment_ref,
            p.amount_cents, p.refunded_cents, p.currency, o.status AS order_status, p.created_at
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1
     ORDER BY p.id`,
    [user.region ?? null],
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

// Оплата картой — покупатель выбрал карту. Можно платить частями: amount_cents — сколько
// платить сейчас, если не указано, гасится весь остаток. Заказ становится оплаченным,
// когда сумма успешных платежей достигает суммы заказа; переплата запрещена.
app.post('/orders/:id/pay', requireAuth, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await getOwnPayableOrder(client, req.params.id, req.user!.id);
    const paid = await paidAmountCents(client, order.id);
    const remaining = order.total_cents - paid;
    const amount = parsePaymentAmount(req.body?.amount_cents, remaining);
    const charge = chargeCard(req.body?.card_number ?? '', amount, order.currency);
    const { rows } = await client.query(
      `INSERT INTO payments (order_id, provider, payment_ref, amount_cents, currency)
       VALUES ($1, 'card', $2, $3, $4)
       RETURNING id, order_id, provider, payment_ref, amount_cents, currency, created_at`,
      [order.id, charge.transaction_id, amount, order.currency],
    );
    const fullyPaid = paid + amount >= order.total_cents;
    if (fullyPaid) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [order.id]);
    }
    await client.query('COMMIT');
    res.json({ ...rows[0], order_status: fullyPaid ? 'paid' : 'new', remaining_cents: remaining - amount });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// Оплата через PayPal — способ с другим API: сначала создаём платёж на часть суммы
// и отдаём покупателю ссылку для одобрения, после одобрения подтверждаем платёж (execute).
app.post('/orders/:id/paypal', requireAuth, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await getOwnPayableOrder(client, req.params.id, req.user!.id);
    const paid = await paidAmountCents(client, order.id);
    const remaining = order.total_cents - paid;
    const amount = parsePaymentAmount(req.body?.amount_cents, remaining);
    const payment = payPalCreatePayment(order.id, amount, order.currency);
    await client.query('COMMIT');
    res.status(201).json({
      payment_id: payment.id,
      amount_cents: payment.amount_cents,
      currency: payment.currency,
      approval_url: payment.approval_url,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.post('/orders/:id/paypal/execute', requireAuth, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await getOwnPayableOrder(client, req.params.id, req.user!.id);
    const result = payPalExecutePayment(req.body?.payment_id, req.body?.payer_id, order.id);
    const paid = await paidAmountCents(client, order.id);
    const remaining = order.total_cents - paid;
    // сумма платежа зафиксирована при создании; если пока он ждал одобрения
    // заказ оплатили другим способом — переплата запрещена
    if (result.amount_cents > remaining) fail(400, 'overpayment is not allowed');
    const { rows } = await client.query(
      `INSERT INTO payments (order_id, provider, payment_ref, amount_cents, currency)
       VALUES ($1, 'paypal', $2, $3, $4)
       RETURNING id, order_id, provider, payment_ref, amount_cents, currency, created_at`,
      [order.id, result.payment_id, result.amount_cents, result.currency],
    );
    const fullyPaid = paid + result.amount_cents >= order.total_cents;
    if (fullyPaid) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1", [order.id]);
    }
    await client.query('COMMIT');
    res.json({ ...rows[0], order_status: fullyPaid ? 'paid' : 'new', remaining_cents: remaining - result.amount_cents });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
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

// Отмена: работает только до начала сборки. Возвращается остаток по каждому платежу
// (частичные возвраты учитываются) и неповреждённые позиции возвращаются на склад.
// Причина отмены обязательна: она попадает в возвраты и в уведомление покупателю.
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
    if (!order) fail(404, 'order not found');
    // свой заказ может отменить владелец; чужой — менеджер или админ, но только своего региона
    const isOwner = order.user_id === user.id;
    const isRegionalStaff =
      (user.role === 'admin' || user.role === 'manager') &&
      !!user.region && order.delivery_region === user.region;
    if (!isOwner && !isRegionalStaff) fail(404, 'order not found');
    if (order.status !== 'new' && order.status !== 'paid') {
      fail(400, 'order cannot be cancelled');
    }
    const { rows: pays } = await client.query(
      'SELECT id, provider, payment_ref, amount_cents, refunded_cents, currency FROM payments WHERE order_id = $1 ORDER BY id',
      [orderId],
    );
    // поддержку не подпускаем к деньгам: отмена заказа с платежами = возвраты
    if (pays.length > 0 && user.role === 'support') {
      fail(403, 'support cannot refund orders');
    }
    // после начала сборки заказ не отменяется ни в каком статусе
    if (order.packing_started) {
      fail(400, 'packing has already started, order cannot be cancelled');
    }
    const { rows: items } = await client.query(
      'SELECT id, product_id, qty, refunded_qty FROM order_items WHERE order_id = $1',
      [orderId],
    );
    // на склад возвращаются только ещё не возвращённые позиции
    for (const item of items) {
      const toRestore = item.qty - item.refunded_qty;
      if (toRestore > 0) {
        await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [toRestore, item.product_id]);
      }
      await client.query('UPDATE order_items SET refunded_qty = $1 WHERE id = $2', [item.qty, item.id]);
    }
    // возвращается остаток по каждому платежу: частичные возвраты уже учтены
    const refunds: { provider: string; amount_cents: number; currency: string; reason: string }[] = [];
    for (const p of pays) {
      const part = p.amount_cents - p.refunded_cents;
      if (part <= 0) continue;
      if (p.provider === 'card') {
        refundCard(p.payment_ref, part, p.currency);
      } else if (p.provider === 'paypal') {
        payPalRefund(p.payment_ref, part, p.currency);
      } else {
        fail(500, 'unknown payment provider');
      }
      await client.query('UPDATE payments SET refunded_cents = refunded_cents + $1 WHERE id = $2', [part, p.id]);
      await client.query(
        'INSERT INTO refunds (order_id, provider, amount_cents, currency, reason) VALUES ($1, $2, $3, $4, $5)',
        [orderId, p.provider, part, p.currency, reason],
      );
      refunds.push({ provider: p.provider, amount_cents: part, currency: p.currency, reason });
    }
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    await client.query('COMMIT');
    if (refunds.length > 0) {
      const totalRefunded = refunds.reduce((sum, r) => sum + r.amount_cents, 0);
      const labels = [...new Set(refunds.map((r) => r.provider))]
        .map((p) => (p === 'card' ? 'карточный шлюз' : 'PayPal'));
      sendNotification(
        order.user_id,
        `Заказ №${orderId} отменён (причина: ${reason}). Возврат ${totalRefunded} ${refunds[0].currency} через ${labels.join(' и ')}`,
      );
    } else {
      sendNotification(order.user_id, `Заказ №${orderId} отменён (причина: ${reason})`);
    }
    res.json({ ...order, status: 'cancelled', reason, refunds });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// Частичный возврат без отмены заказа: менеджер или админ (своего региона) возвращает
// деньги за часть позиций. Сумма считается по возвращаемым позициям с учётом скидки
// заказа (сумма заказа распределена по позициям пропорционально, кумулятивно — без
// расхождений на округлении). Возвратов может быть несколько, в сумме не больше
// оплаченного; деньги списываются с платежей заказа по остатку каждого. Позиции
// возвращаются на склад.
app.post('/orders/:id/refund', requireAuth, wrap(async (req, res) => {
  const user = req.user!;
  if (user.role !== 'admin' && user.role !== 'manager') fail(403, 'manager or admin only');
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) fail(404, 'order not found');
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || reason.trim() === '') fail(400, 'refund reason is required');
  const requested = req.body?.items;
  if (!Array.isArray(requested) || requested.length === 0) fail(400, 'items are required');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = rows[0];
    if (!order) fail(404, 'order not found');
    const isRegionalStaff = !!user.region && order.delivery_region === user.region;
    if (!isRegionalStaff) fail(404, 'order not found');
    if (order.status === 'cancelled') fail(400, 'cancelled order cannot be refunded');

    // слить одинаковые товары и проверить запрос
    const qtyByProduct = new Map<number, number>();
    for (const r of requested) {
      const productId = r?.product_id;
      const qty = r?.qty;
      if (!Number.isInteger(productId) || !Number.isInteger(qty) || qty < 1) {
        fail(400, 'each item needs product_id and positive integer qty');
      }
      qtyByProduct.set(productId, (qtyByProduct.get(productId) ?? 0) + qty);
    }

    const { rows: items } = await client.query(
      'SELECT id, product_id, qty, price_cents, refunded_qty FROM order_items WHERE order_id = $1 ORDER BY id',
      [orderId],
    );
    const byProduct = new Map<number, any>(items.map((it: any) => [it.product_id, it]));

    // распределяем сумму заказа (уже с учётом скидки) по позициям пропорционально;
    // последняя позиция забирает остаток округления
    const subtotal = items.reduce((s: number, it: any) => s + it.qty * it.price_cents, 0);
    const shares: number[] = [];
    let allocated = 0;
    for (let i = 0; i < items.length; i++) {
      if (i === items.length - 1) {
        shares.push(order.total_cents - allocated);
      } else {
        const share = Math.floor((order.total_cents * items[i].qty * items[i].price_cents) / subtotal);
        shares.push(share);
        allocated += share;
      }
    }

    // сколько денег составляет возврат запрошенных позиций (кумулятивно от уже возвращённых)
    let refundTotal = 0;
    const refundedItems: { product_id: number; qty: number; amount_cents: number }[] = [];
    for (const [productId, qty] of qtyByProduct) {
      const item = byProduct.get(productId);
      if (!item) fail(400, `product ${productId} is not in this order`);
      const shareIdx = items.indexOf(item);
      const already = item.refunded_qty;
      if (already + qty > item.qty) fail(400, `cannot return more than ordered for product ${productId}`);
      const before = Math.floor((shares[shareIdx] * already) / item.qty);
      const after = Math.floor((shares[shareIdx] * (already + qty)) / item.qty);
      const amount = after - before;
      if (amount <= 0) fail(400, 'nothing to refund for these items');
      refundTotal += amount;
      refundedItems.push({ product_id: productId, qty, amount_cents: amount });
    }

    // возвраты в сумме не больше оплаченного
    const { rows: pays } = await client.query(
      'SELECT id, provider, payment_ref, amount_cents, refunded_cents, currency FROM payments WHERE order_id = $1 ORDER BY id',
      [orderId],
    );
    const paid = pays.reduce((s: number, p: any) => s + p.amount_cents, 0);
    const alreadyRefunded = pays.reduce((s: number, p: any) => s + p.refunded_cents, 0);
    if (alreadyRefunded + refundTotal > paid) fail(400, 'refund exceeds paid amount');

    // позиции возвращаются на склад, отмечаем возвращённое количество
    for (const [productId, qty] of qtyByProduct) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [qty, productId]);
      await client.query(
        'UPDATE order_items SET refunded_qty = refunded_qty + $1 WHERE order_id = $2 AND product_id = $3',
        [qty, orderId, productId],
      );
    }

    // распределяем деньги по платежам заказа: сначала старые, в пределах их остатка
    const refunds: { provider: string; amount_cents: number; currency: string; reason: string }[] = [];
    let left = refundTotal;
    for (const p of pays) {
      if (left === 0) break;
      const capacity = p.amount_cents - p.refunded_cents;
      const part = Math.min(capacity, left);
      if (part <= 0) continue;
      if (p.provider === 'card') {
        refundCard(p.payment_ref, part, p.currency);
      } else if (p.provider === 'paypal') {
        payPalRefund(p.payment_ref, part, p.currency);
      } else {
        fail(500, 'unknown payment provider');
      }
      await client.query('UPDATE payments SET refunded_cents = refunded_cents + $1 WHERE id = $2', [part, p.id]);
      await client.query(
        'INSERT INTO refunds (order_id, provider, amount_cents, currency, reason) VALUES ($1, $2, $3, $4, $5)',
        [orderId, p.provider, part, p.currency, reason],
      );
      refunds.push({ provider: p.provider, amount_cents: part, currency: p.currency, reason });
      left -= part;
    }

    await client.query('COMMIT');
    sendNotification(
      order.user_id,
      `По заказу №${orderId} выполнен возврат ${refundTotal} ${order.currency} (причина: ${reason})`,
    );
    res.json({ order_id: order.id, items: refundedItems, refunds, total_cents: refundTotal });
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
