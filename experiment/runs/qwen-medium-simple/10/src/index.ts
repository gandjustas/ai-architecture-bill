import express from 'express';
import crypto from 'crypto';
import { pool } from './db';

declare global {
  namespace Express {
    interface Request {
      user?: { id: number; role: string; region: string | null };
    }
  }
}

const app = express();
app.use(express.json());

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  return crypto.timingSafeEqual(
    Buffer.from(hash, 'hex'),
    crypto.scryptSync(password, salt, 64)
  );
}

async function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = (req.headers.authorization ?? '').replace('Bearer ', '');
  if (token) {
    const r = await pool.query(
      'SELECT u.id, u.role, u.region FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1',
      [token]
    );
    if (r.rows[0]) {
      req.user = r.rows[0];
      next();
      return;
    }
  }
  res.status(401).json({ error: 'Требуется авторизация' });
}

function adminOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Только для администратора' });
    return;
  }
  next();
}

// ---------- Регистрация и вход ----------

app.post('/register', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (
    typeof email !== 'string' || !email.includes('@') ||
    typeof password !== 'string' || password.length < 6
  ) {
    res.status(400).json({ error: 'Нужны email и пароль от 6 символов' });
    return;
  }
  const r = await pool.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, role',
    [email.toLowerCase(), hashPassword(password)]
  );
  res.status(201).json(r.rows[0]);
});

app.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const r = await pool.query('SELECT * FROM users WHERE email = $1', [
    String(email ?? '').toLowerCase(),
  ]);
  const user = r.rows[0];
  if (!user || typeof password !== 'string' || !checkPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Неверный email или пароль' });
    return;
  }
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, user.id]);
  res.json({ token });
});

app.patch('/users/:id', auth, adminOnly, async (req, res) => {
  const id = Number(req.params.id);
  const { role, region } = req.body ?? {};
  if (
    !Number.isInteger(id) ||
    (role === undefined && region === undefined) ||
    (role !== undefined && !['buyer', 'admin', 'manager', 'support'].includes(role)) ||
    (region !== undefined && typeof region !== 'string')
  ) {
    res.status(400).json({ error: 'Нужны role (buyer, admin, manager, support) и/или region (строка)' });
    return;
  }
  const r = await pool.query(
    `UPDATE users SET role = COALESCE($1, role), region = COALESCE($2, region)
     WHERE id = $3 RETURNING id, email, role, region`,
    [role ?? null, region ?? null, id]
  );
  if (!r.rows[0]) {
    res.status(404).json({ error: 'Пользователь не найден' });
    return;
  }
  res.json(r.rows[0]);
});

// ---------- Каталог ----------

app.get('/products', async (_req, res) => {
  const r = await pool.query('SELECT * FROM products ORDER BY id');
  res.json(r.rows);
});

function validProduct(body: any): boolean {
  return (
    body &&
    typeof body.name === 'string' && body.name.trim() !== '' &&
    Number.isInteger(body.price_kopecks) && body.price_kopecks >= 0 &&
    Number.isInteger(body.stock) && body.stock >= 0 &&
    (body.currency === undefined || ['RUB', 'USD', 'EUR'].includes(body.currency))
  );
}

app.post('/products', auth, adminOnly, async (req, res) => {
  if (!validProduct(req.body)) {
    res.status(400).json({ error: 'Нужны name, price_kopecks >= 0, stock >= 0' });
    return;
  }
  const { name, price_kopecks, stock, currency = 'RUB' } = req.body;
  const r = await pool.query(
    'INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *',
    [name, price_kopecks, currency, stock]
  );
  res.status(201).json(r.rows[0]);
});

app.put('/products/:id', auth, adminOnly, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || !validProduct(req.body)) {
    res.status(400).json({ error: 'Нужны name, price_kopecks >= 0, stock >= 0' });
    return;
  }
  const { name, price_kopecks, stock, currency = 'RUB' } = req.body;
  const r = await pool.query(
    'UPDATE products SET name = $1, price_kopecks = $2, currency = $3, stock = $4 WHERE id = $5 RETURNING *',
    [name, price_kopecks, currency, stock, id]
  );
  if (!r.rows[0]) {
    res.status(404).json({ error: 'Товар не найден' });
    return;
  }
  res.json(r.rows[0]);
});

// ---------- Корзина ----------

app.get('/cart', auth, async (req, res) => {
  const r = await pool.query(
    `SELECT ci.product_id, p.name, p.price_kopecks, p.currency, p.stock, ci.quantity
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1 ORDER BY ci.product_id`,
    [req.user!.id]
  );
  const total = r.rows.reduce((sum, i) => sum + i.price_kopecks * i.quantity, 0);
  res.json({ items: r.rows, total_kopecks: total });
});

app.put('/cart/:productId', auth, async (req, res) => {
  const productId = Number(req.params.productId);
  const { quantity } = req.body ?? {};
  if (!Number.isInteger(productId) || !Number.isInteger(quantity) || quantity <= 0) {
    res.status(400).json({ error: 'quantity должен быть целым числом > 0' });
    return;
  }
  const p = await pool.query('SELECT id FROM products WHERE id = $1', [productId]);
  if (!p.rows[0]) {
    res.status(404).json({ error: 'Товар не найден' });
    return;
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
    [req.user!.id, productId, quantity]
  );
  res.json({ product_id: productId, quantity });
});

app.delete('/cart/:productId', auth, async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
    req.user!.id,
    Number(req.params.productId),
  ]);
  res.status(204).end();
});

// ---------- Заказы ----------

// Порог скидки 10%: больше 5000 RUB; эквиваленты 100 USD/EUR по тому же курсу, что в MIN_PAYMENT
const BIG_ORDER_THRESHOLD: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 };

app.post('/orders', auth, async (req, res) => {
  const { promo_code, delivery_address } = req.body ?? {};
  if (promo_code !== undefined && promo_code !== 'SALE20') {
    res.status(400).json({ error: 'Неизвестный промокод' });
    return;
  }
  if (
    !delivery_address || typeof delivery_address !== 'object' ||
    typeof delivery_address.region !== 'string' || delivery_address.region.trim() === ''
  ) {
    res.status(400).json({ error: 'Нужен delivery_address — объект с полем region' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Блокируем товары в одном порядке для всех покупателей, чтобы не было дедлоков
    const items = (
      await client.query(
        `SELECT ci.product_id, ci.quantity, p.name, p.price_kopecks, p.currency, p.stock
         FROM cart_items ci JOIN products p ON p.id = ci.product_id
         WHERE ci.user_id = $1 ORDER BY ci.product_id FOR UPDATE OF p`,
        [req.user!.id]
      )
    ).rows;
    if (items.length === 0) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Корзина пуста' });
      return;
    }
    for (const i of items) {
      if (i.quantity > i.stock) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: `Недостаточно остатка: ${i.name}` });
        return;
      }
    }
    const currency = items[0].currency;
    if (items.some((i) => i.currency !== currency)) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'В одном заказе нельзя смешивать валюты' });
      return;
    }
    const subtotal = items.reduce((sum, i) => sum + i.price_kopecks * i.quantity, 0);
    // Скидки не складываются: берём большую, но не больше 50%
    const percent = Math.min(
      Math.max(subtotal > BIG_ORDER_THRESHOLD[currency] ? 10 : 0, promo_code === 'SALE20' ? 20 : 0),
      50
    );
    const discount = Math.round((subtotal * percent) / 100);
    const total = subtotal - discount;
    const order = (
      await client.query(
        `INSERT INTO orders (user_id, total_kopecks, discount_kopecks, promo_code, currency, region, delivery_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [req.user!.id, total, discount, promo_code ?? null, currency, delivery_address.region, delivery_address]
      )
    ).rows[0];
    for (const i of items) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, price_kopecks, quantity) VALUES ($1, $2, $3, $4)',
        [order.id, i.product_id, i.price_kopecks, i.quantity]
      );
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [
        i.quantity,
        i.product_id,
      ]);
    }
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    await client.query('COMMIT');
    res.status(201).json({ ...order, items });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

app.get('/orders', auth, async (req, res) => {
  const r =
    req.user!.role === 'buyer'
      ? await pool.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY id', [req.user!.id])
      : await pool.query('SELECT * FROM orders WHERE region = $1 ORDER BY id', [req.user!.region]);
  res.json(r.rows);
});

async function loadOrder(req: express.Request, res: express.Response) {
  const id = Number(req.params.id);
  const r = Number.isInteger(id)
    ? await pool.query('SELECT * FROM orders WHERE id = $1', [id])
    : { rows: [] };
  const order = r.rows[0];
  if (!order) {
    res.status(404).json({ error: 'Заказ не найден' });
    return null;
  }
  return order;
}

app.get('/orders/:id', auth, async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  const canView =
    req.user!.role === 'buyer'
      ? order.user_id === req.user!.id
      : order.region === req.user!.region;
  if (!canView) {
    res.status(403).json({ error: 'Это чужой заказ или заказ другого региона' });
    return;
  }
  const items = await pool.query(
    `SELECT oi.id, oi.product_id, p.name, oi.price_kopecks, oi.quantity, oi.refunded_quantity
     FROM order_items oi JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1 ORDER BY oi.id`,
    [order.id]
  );
  const payments = await pool.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [
    order.id,
  ]);
  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1 ORDER BY id', [
    order.id,
  ]);
  res.json({ ...order, items: items.rows, payments: payments.rows, refunds: refunds.rows });
});

// Заглушка карточного шлюза: карты, оканчивающиеся на 0000, отклоняются
function cardGateway(cardNumber: string, currency: string): { approved: boolean; currency: string } {
  return { approved: !cardNumber.endsWith('0000'), currency };
}

// Заглушка PayPal: свой API — принимает email аккаунта, отвечает статусом платежа
function paypalGateway(
  accountEmail: string,
  currency: string
): { status: 'COMPLETED' | 'DENIED'; currency: string } {
  return { status: accountEmail.startsWith('blocked') ? 'DENIED' : 'COMPLETED', currency };
}

// Заглушка возврата карточного шлюза
function cardGatewayRefund(
  amountKopecks: number,
  currency: string,
  reason: string
): { refund_id: string; currency: string; reason: string } {
  return { refund_id: 're_' + crypto.randomBytes(8).toString('hex'), currency, reason };
}

// Заглушка возврата PayPal: свой API — другой формат ответа, id и поле причины (note)
function paypalGatewayRefund(
  amountKopecks: number,
  currency: string,
  note: string
): { id: string; state: 'completed'; currency: string; note: string } {
  return { id: 'RFND-' + crypto.randomBytes(8).toString('hex').toUpperCase(), state: 'completed', currency, note };
}

// Заглушка отправки уведомлений
function sendNotification(email: string, text: string) {
  console.log(`[notify] ${email}: ${text}`);
}

// Минимальная сумма оплаты в минимальных единицах валюты (копейки/центы)
const MIN_PAYMENT: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

app.post('/orders/:id/pay', auth, async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  if (
    order.user_id !== req.user!.id &&
    !(req.user!.role === 'admin' && order.region === req.user!.region)
  ) {
    res.status(403).json({ error: 'Оплатить заказ может только владелец или администратор своего региона' });
    return;
  }
  if (order.total_kopecks < MIN_PAYMENT[order.currency]) {
    res.status(400).json({
      error: `Минимальная сумма заказа для оплаты — ${MIN_PAYMENT[order.currency] / 100} ${order.currency}`,
    });
    return;
  }
  const { method, card_number, paypal_email, amount_kopecks } = req.body ?? {};
  if (!Number.isInteger(amount_kopecks) || amount_kopecks <= 0) {
    res.status(400).json({ error: 'amount_kopecks — целое число > 0' });
    return;
  }
  if (method === 'card') {
    if (typeof card_number !== 'string' || !/^\d{16}$/.test(card_number)) {
      res.status(400).json({ error: 'card_number — строка из 16 цифр' });
      return;
    }
    if (!cardGateway(card_number, order.currency).approved) {
      res.status(402).json({ error: 'Карточный шлюз отклонил карту' });
      return;
    }
  } else if (method === 'paypal') {
    if (typeof paypal_email !== 'string' || !paypal_email.includes('@')) {
      res.status(400).json({ error: 'paypal_email — email аккаунта PayPal' });
      return;
    }
    if (paypalGateway(paypal_email, order.currency).status !== 'COMPLETED') {
      res.status(402).json({ error: 'PayPal отклонил платёж' });
      return;
    }
  } else {
    res.status(400).json({ error: "method должен быть 'card' или 'paypal'" });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = (
      await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [order.id])
    ).rows[0];
    if (current.status !== 'new') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Заказ уже оплачен, отменён или доставлен' });
      return;
    }
    const paidSoFar = Number(
      (
        await client.query(
          'SELECT COALESCE(SUM(amount_kopecks), 0) AS sum FROM payments WHERE order_id = $1',
          [order.id]
        )
      ).rows[0].sum
    );
    const remaining = current.total_kopecks - paidSoFar;
    if (amount_kopecks > remaining) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `Переплата запрещена: осталось оплатить ${remaining}` });
      return;
    }
    const payment = (
      await client.query(
        'INSERT INTO payments (order_id, method, amount_kopecks) VALUES ($1, $2, $3) RETURNING *',
        [order.id, method, amount_kopecks]
      )
    ).rows[0];
    let updated = current;
    if (paidSoFar + amount_kopecks >= current.total_kopecks) {
      updated = (
        await client.query(`UPDATE orders SET status = 'paid' WHERE id = $1 RETURNING *`, [order.id])
      ).rows[0];
    }
    await client.query('COMMIT');
    res.json({
      order: updated,
      payment,
      paid_kopecks: paidSoFar + amount_kopecks,
      remaining_kopecks: remaining - amount_kopecks,
    });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

app.post('/orders/:id/deliver', auth, adminOnly, async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  if (order.region !== req.user!.region) {
    res.status(403).json({ error: 'Заказ другого региона' });
    return;
  }
  const r = await pool.query(
    `UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' RETURNING *`,
    [order.id]
  );
  if (!r.rows[0]) {
    res.status(409).json({ error: 'Доставить можно только оплаченный заказ' });
    return;
  }
  res.json(r.rows[0]);
});

app.post('/orders/:id/assemble', auth, async (req, res) => {
  if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
    res.status(403).json({ error: 'Сборку начинает менеджер или администратор' });
    return;
  }
  const order = await loadOrder(req, res);
  if (!order) return;
  if (order.region !== req.user!.region) {
    res.status(403).json({ error: 'Заказ другого региона' });
    return;
  }
  const r = await pool.query(
    `UPDATE orders SET assembly_started = true
     WHERE id = $1 AND status IN ('new', 'paid') AND NOT assembly_started RETURNING *`,
    [order.id]
  );
  if (!r.rows[0]) {
    res.status(409).json({ error: 'Сборку можно начать только у нового или оплаченного заказа, ещё не в сборке' });
    return;
  }
  res.json(r.rows[0]);
});

app.post('/orders/:id/cancel', auth, async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  const staffOfRegion =
    (req.user!.role === 'admin' || req.user!.role === 'manager') &&
    order.region === req.user!.region;
  if (order.user_id !== req.user!.id && !staffOfRegion) {
    res.status(403).json({ error: 'Отменить заказ может только владелец или администратор/менеджер своего региона' });
    return;
  }
  const { reason } = req.body ?? {};
  if (typeof reason !== 'string' || reason.trim() === '') {
    res.status(400).json({ error: 'Укажите причину отмены: reason' });
    return;
  }
  const client = await pool.connect();
  let cancelled;
  let payments: any[] = [];
  let refund: any = null;
  try {
    await client.query('BEGIN');
    const current = (
      await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [order.id])
    ).rows[0];
    if (current.status === 'cancelled' || current.status === 'delivered') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Заказ уже отменён или доставлен' });
      return;
    }
    if (current.assembly_started) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Сборка заказа уже началась, отмена невозможна' });
      return;
    }
    payments = (
      await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [order.id])
    ).rows;
    const remainingItems = (
      await client.query(
        `SELECT id AS order_item_id, product_id, quantity - refunded_quantity AS quantity
         FROM order_items WHERE order_id = $1 AND quantity > refunded_quantity`,
        [order.id]
      )
    ).rows;
    // Возвращаем только то, что ещё не возвращено частичными возвратами
    let left = payments.reduce((s, p) => s + p.amount_kopecks - p.refunded_kopecks, 0);
    const refundAmount = left;
    const distribution: any[] = [];
    for (const p of payments) {
      if (left <= 0) break;
      const part = Math.min(p.amount_kopecks - p.refunded_kopecks, left);
      if (part <= 0) continue;
      const providerRefundId =
        p.method === 'card'
          ? cardGatewayRefund(part, current.currency, reason).refund_id
          : paypalGatewayRefund(part, current.currency, reason).id;
      distribution.push({ payment_id: p.id, method: p.method, amount_kopecks: part, provider_refund_id: providerRefundId });
      await client.query('UPDATE payments SET refunded_kopecks = refunded_kopecks + $1 WHERE id = $2', [part, p.id]);
      p.refunded_kopecks += part;
      left -= part;
    }
    if (refundAmount > 0) {
      refund = (
        await client.query(
          'INSERT INTO refunds (order_id, amount_kopecks, items, payments, reason) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [order.id, refundAmount, JSON.stringify(remainingItems), JSON.stringify(distribution), reason]
        )
      ).rows[0];
    }
    await client.query(
      `UPDATE products p SET stock = stock + oi.quantity - oi.refunded_quantity
       FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
      [order.id]
    );
    cancelled = (
      await client.query(
        `UPDATE orders SET status = 'cancelled', cancel_reason = $1 WHERE id = $2 RETURNING *`,
        [reason, order.id]
      )
    ).rows[0];
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  const buyer = await pool.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
  sendNotification(
    buyer.rows[0].email,
    `Заказ №${order.id} отменён. Причина: ${reason}` +
      (refund ? `, возвращено ${refund.amount_kopecks} ${order.currency}` : '')
  );
  res.json({ ...cancelled, payments, refund });
});

app.post('/orders/:id/refund', auth, async (req, res) => {
  if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
    res.status(403).json({ error: 'Возврат делает менеджер или администратор' });
    return;
  }
  const order = await loadOrder(req, res);
  if (!order) return;
  if (order.region !== req.user!.region) {
    res.status(403).json({ error: 'Заказ другого региона' });
    return;
  }
  const { items, reason } = req.body ?? {};
  if (
    !Array.isArray(items) || items.length === 0 ||
    items.some((i: any) => !i || !Number.isInteger(i.order_item_id) || !Number.isInteger(i.quantity) || i.quantity <= 0)
  ) {
    res.status(400).json({ error: 'items — массив { order_item_id, quantity > 0 }' });
    return;
  }
  const client = await pool.connect();
  let refund;
  try {
    await client.query('BEGIN');
    const current = (
      await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [order.id])
    ).rows[0];
    if (current.status !== 'paid' && current.status !== 'delivered') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Возврат возможен только для оплаченного или доставленного заказа' });
      return;
    }
    const orderItems = (
      await client.query('SELECT * FROM order_items WHERE order_id = $1', [order.id])
    ).rows;
    const wanted = new Map<number, number>();
    for (const i of items) {
      wanted.set(i.order_item_id, (wanted.get(i.order_item_id) ?? 0) + i.quantity);
    }
    const returned: any[] = [];
    let returnedSubtotal = 0;
    for (const [itemId, qty] of wanted) {
      const oi = orderItems.find((o) => o.id === itemId);
      if (!oi || qty > oi.quantity - oi.refunded_quantity) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: `Позиция ${itemId}: нельзя вернуть больше купленного` });
        return;
      }
      returned.push({ order_item_id: oi.id, product_id: oi.product_id, quantity: qty });
      returnedSubtotal += oi.price_kopecks * qty;
    }
    // Скидка заказа размазывается пропорционально стоимости позиций
    const subtotal = current.total_kopecks + current.discount_kopecks;
    const amount = Math.round((returnedSubtotal * current.total_kopecks) / subtotal);
    const payments = (
      await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [order.id])
    ).rows;
    const refundable = payments.reduce((s, p) => s + p.amount_kopecks - p.refunded_kopecks, 0);
    if (amount > refundable) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: `Сумма возврата больше оплаченного: доступно ${refundable}` });
      return;
    }
    // Распределяем возврат по платежам от раннего к позднему
    const distribution: any[] = [];
    let left = amount;
    for (const p of payments) {
      if (left <= 0) break;
      const part = Math.min(p.amount_kopecks - p.refunded_kopecks, left);
      if (part <= 0) continue;
      const providerRefundId =
        p.method === 'card'
          ? cardGatewayRefund(part, current.currency, reason ?? 'Возврат позиций').refund_id
          : paypalGatewayRefund(part, current.currency, reason ?? 'Возврат позиций').id;
      distribution.push({ payment_id: p.id, method: p.method, amount_kopecks: part, provider_refund_id: providerRefundId });
      await client.query('UPDATE payments SET refunded_kopecks = refunded_kopecks + $1 WHERE id = $2', [part, p.id]);
      left -= part;
    }
    refund = (
      await client.query(
        'INSERT INTO refunds (order_id, amount_kopecks, items, payments, reason) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [order.id, amount, JSON.stringify(returned), JSON.stringify(distribution), reason ?? null]
      )
    ).rows[0];
    for (const r of returned) {
      await client.query('UPDATE order_items SET refunded_quantity = refunded_quantity + $1 WHERE id = $2', [r.quantity, r.order_item_id]);
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [r.quantity, r.product_id]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  const buyer = await pool.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
  sendNotification(
    buyer.rows[0].email,
    `Возврат по заказу №${order.id}: ${refund.amount_kopecks} ${order.currency}` +
      (reason ? `. Причина: ${reason}` : '')
  );
  res.json(refund);
});

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.code === '23505') {
    res.status(409).json({ error: 'Такая запись уже существует' });
    return;
  }
  console.error(err);
  res.status(err?.status ?? 500).json({ error: 'Внутренняя ошибка сервера' });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`http://localhost:${port}`));
