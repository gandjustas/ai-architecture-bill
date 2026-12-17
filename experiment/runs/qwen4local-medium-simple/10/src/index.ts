import 'dotenv/config';
import express from 'express';
import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const app = express();
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const JWT_SECRET = proces…CRET || 'dev-secret-change-me';

// ---------- типы ----------

interface AuthUser {
  id: number;
  email: string;
  role: 'buyer' | 'manager' | 'support' | 'admin';
  region: string;
}

const CURRENCIES = ['RUB', 'USD', 'EUR'];

// Минимальная сумма заказа в копейках: 100 RUB / 2 USD / 2 EUR.
// Заказ с меньшей суммой нельзя оплатить.
const MIN_AMOUNT_CENTS: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// Порог «крупного заказа» (больше 5000 рублей) и его эквиваленты в других валютах, в копейках.
const BIG_ORDER_THRESHOLD_CENTS: Record<string, number> = { RUB: 500000, USD: 5000, EUR: 5000 };

// Промокод на скидку 20%.
const PROMO_CODE = 'SALE20';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// Обёртка, чтобы ошибки из async-обработчиков попадали в error middleware
function wrap(fn: express.RequestHandler): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// ---------- аутентификация ----------

function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    const payload = jwt.verify(token, JWT_SECRET) as AuthUser;
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Требуется авторизация' });
  }
}

function adminOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Требуются права администратора' });
  }
  next();
}

// ---------- регистрация и вход ----------

app.post('/api/auth/register', wrap(async (req, res) => {
  const { email, password } = req.body;
  const region = String(req.body?.region || '').trim() || 'unspecified';
  if (!email || !password || password.length < 6) {
    return res.status(400).json({ error: 'Укажите email и пароль (минимум 6 символов)' });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
       RETURNING id, email, role, region`,
      [email, hash, region]
    );
    res.json(rows[0]);
  } catch (e: any) {
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Этот email уже зарегистрирован' });
    }
    throw e;
  }
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Укажите email и пароль' });
  }
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Неверный email или пароль' });
  }
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role, region: user.region }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token });
}));

// ---------- каталог товаров ----------

app.get('/api/products', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT id, title, price_cents, currency, stock FROM products ORDER BY id');
  res.json(rows);
}));

app.post('/api/products', auth, adminOnly, wrap(async (req, res) => {
  const { title, price_cents, currency = 'RUB', stock } = req.body;
  if (!title || !Number.isInteger(price_cents) || price_cents < 0 || !Number.isInteger(stock) || stock < 0 || !CURRENCIES.includes(currency)) {
    return res.status(400).json({ error: `Укажите title, price_cents (копейки, целое), stock (целое) и currency (${CURRENCIES.join(', ')})` });
  }
  const { rows } = await pool.query(
    `INSERT INTO products (title, price_cents, currency, stock) VALUES ($1, $2, $3, $4) RETURNING *`,
    [title, price_cents, currency, stock]
  );
  res.json(rows[0]);
}));

app.put('/api/products/:id', auth, adminOnly, wrap(async (req, res) => {
  const { title, price_cents, currency = 'RUB', stock } = req.body;
  if (!title || !Number.isInteger(price_cents) || price_cents < 0 || !Number.isInteger(stock) || stock < 0 || !CURRENCIES.includes(currency)) {
    return res.status(400).json({ error: `Укажите title, price_cents (копейки, целое), stock (целое) и currency (${CURRENCIES.join(', ')})` });
  }
  const { rows } = await pool.query(
    `UPDATE products SET title = $1, price_cents = $2, currency = $3, stock = $4 WHERE id = $5 RETURNING *`,
    [title, price_cents, currency, stock, req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Товар не найден' });
  res.json(rows[0]);
}));

app.delete('/api/products/:id', auth, adminOnly, wrap(async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
  if (rowCount === 0) return res.status(404).json({ error: 'Товар не найден' });
  res.json({ ok: true });
}));

// ---------- корзина ----------

app.get('/api/cart', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id AS product_id, p.title, p.price_cents, p.currency, p.stock, ci.qty
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.product_id`,
    [req.user!.id]
  );
  res.json(rows);
}));

app.post('/api/cart', auth, wrap(async (req, res) => {
  const { productId, qty } = req.body;
  if (!productId || !Number.isInteger(qty) || qty < 1) {
    return res.status(400).json({ error: 'Укажите productId и qty >= 1' });
  }
  const { rows: productRows } = await pool.query('SELECT title, stock FROM products WHERE id = $1', [productId]);
  if (productRows.length === 0) return res.status(404).json({ error: 'Товар не найден' });

  const { rows: cartRows } = await pool.query(
    'SELECT qty FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [req.user!.id, productId]
  );
  const totalQty = (cartRows[0]?.qty || 0) + qty;
  if (totalQty > productRows[0].stock) {
    return res.status(400).json({ error: `Недостаточно остатка на складе: ${productRows[0].title}` });
  }

  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET qty = cart_items.qty + $3`,
    [req.user!.id, productId, qty]
  );
  res.json({ ok: true });
}));

app.delete('/api/cart/:productId', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [req.user!.id, req.params.productId]);
  res.json({ ok: true });
}));

// ---------- оформление заказа ----------

app.post('/api/orders', auth, wrap(async (req, res) => {
  const promoCode = String(req.body?.promoCode || '').trim();

  // Регион доставки берётся из адреса доставки: «РЕГИОН, адрес».
  const shippingAddress = String(req.body?.shippingAddress || '').trim();
  const commaIndex = shippingAddress.indexOf(',');
  if (!shippingAddress || commaIndex === -1) {
    return res.status(400).json({ error: 'Укажите адрес доставки в формате "РЕГИОН, адрес"' });
  }
  const deliveryRegion = shippingAddress.slice(0, commaIndex).trim();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Блокируем строки товаров, чтобы параллельные заказы не списали один и тот же остаток
    const cart = await client.query(
      `SELECT ci.product_id, ci.qty, p.title, p.price_cents, p.currency, p.stock
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       FOR UPDATE OF p`,
      [req.user!.id]
    );
    if (cart.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Корзина пуста' });
    }

    // В одном заказе нельзя смешивать товары в разных валютах
    const currencies = new Set(cart.rows.map((item: any) => item.currency));
    if (currencies.size > 1) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'В заказе не могут быть товары в разных валютах' });
    }
    const currency = cart.rows[0].currency;

    let totalCents = 0;
    for (const item of cart.rows) {
      if (item.qty > item.stock) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Недостаточно остатка на складе: ${item.title}` });
      }
      totalCents += item.price_cents * item.qty;
    }

    // Скидка: большая из «10% при сумме больше порога» и «20% по промокоду SALE20»,
    // скидки не складываются; скидка не может превышать 50% суммы.
    let discountPercent = 0;
    if (totalCents > BIG_ORDER_THRESHOLD_CENTS[currency]) {
      discountPercent = 10;
    }
    if (promoCode === PROMO_CODE) {
      discountPercent = 20;
    }
    let discountCents = Math.floor((totalCents * discountPercent) / 100);
    discountCents = Math.min(discountCents, Math.floor(totalCents / 2));
    totalCents -= discountCents;

    const order = await client.query(
      `INSERT INTO orders (user_id, total_cents, discount_cents, currency, shipping_address, delivery_region)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, status, total_cents, discount_cents, currency, shipping_address, delivery_region, created_at`,
      [req.user!.id, totalCents, discountCents, currency, shippingAddress, deliveryRegion]
    );
    const orderId = order.rows[0].id;

    for (const item of cart.rows) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, title, price_cents, qty) VALUES ($1, $2, $3, $4, $5)`,
        [orderId, item.product_id, item.title, item.price_cents, item.qty]
      );
      await client.query(
        `UPDATE products SET stock = stock - $1 WHERE id = $2`,
        [item.qty, item.product_id]
      );
    }

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    await client.query('COMMIT');
    res.json(order.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// ---------- оплата (заглушка платёжного шлюза) ----------

// Заглушка карточного шлюза: платёж всегда успешен.
function payWithCardGateway(orderId: number, amountCents: number, currency: string) {
  return { success: true, transactionId: `card-stub-${orderId}-${amountCents}-${currency}` };
}

// Заглушка PayPal API: у PayPal отдельный API (создание платежа + подтверждение),
// здесь платёж всегда успешен.
function payWithPaypalGateway(orderId: number, amountCents: number, currency: string) {
  return { success: true, transactionId: `paypal-stub-${orderId}-${amountCents}-${currency}` };
}

// Заглушки возврата денег через того же провайдера, которым платили (в валюте заказа, с причиной отмены).
function refundWithCardGateway(transactionId: string, currency: string, reason: string) {
  return { success: true, refundId: `card-refund-${transactionId}-${currency}`, reason };
}

function refundWithPaypalGateway(transactionId: string, currency: string, reason: string) {
  return { success: true, refundId: `paypal-refund-${transactionId}-${currency}`, reason };
}

// Заглушка отправки уведомления покупателю.
function notifyUser(email: string, message: string) {
  console.log(`[уведомление] ${email}: ${message}`);
}

app.post('/api/orders/:id/pay', auth, wrap(async (req, res) => {
  const method = req.body?.method || 'card';
  if (method !== 'card' && method !== 'paypal') {
    return res.status(400).json({ error: 'Способ оплаты: card или paypal' });
  }

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.user_id !== req.user!.id && req.user!.role !== 'admin') {
    return res.status(403).json({ error: 'Чужой заказ' });
  }
  if (order.status !== 'pending') {
    return res.status(400).json({ error: 'Оплатить можно только заказ в статусе ожидания' });
  }

  // Бизнес-правило: заказ нельзя оплатить, если сумма меньше минимальной для валюты заказа.
  const minCents = MIN_AMOUNT_CENTS[order.currency];
  if (order.total_cents < minCents) {
    return res.status(400).json({ error: `Минимальная сумма заказа — ${minCents / 100} ${order.currency}` });
  }

  // Сумма уже успешных платежей и остаток к оплате.
  const { rows: paidRows } = await pool.query(
    'SELECT COALESCE(SUM(amount_cents), 0) AS paid_cents FROM payments WHERE order_id = $1',
    [order.id]
  );
  const paidCents = Number(paidRows[0].paid_cents);
  const remainingCents = order.total_cents - paidCents;

  // Сумма платежа: по умолчанию — весь остаток. Переплата запрещена.
  let amountCents = remainingCents;
  if (req.body?.amount_cents !== undefined) {
    amountCents = req.body.amount_cents;
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return res.status(400).json({ error: 'amount_cents должен быть целым числом больше нуля' });
    }
    if (amountCents > remainingCents) {
      return res.status(400).json({ error: `Переплата запрещена: остаток к оплате — ${remainingCents / 100} ${order.currency}` });
    }
  }

  const payment = method === 'paypal'
    ? payWithPaypalGateway(order.id, amountCents, order.currency)
    : payWithCardGateway(order.id, amountCents, order.currency);
  if (!payment.success) {
    return res.status(402).json({ error: 'Оплата не прошла' });
  }

  // Сохраняем успешный платёж (заказ можно оплачивать частями и разными способами).
  await pool.query(
    `INSERT INTO payments (order_id, method, transaction_id, amount_cents, currency)
     VALUES ($1, $2, $3, $4, $5)`,
    [order.id, method, payment.transactionId, amountCents, order.currency]
  );

  const newPaidCents = paidCents + amountCents;
  const fullyPaid = newPaidCents >= order.total_cents;
  const updated = await pool.query(
    fullyPaid
      ? `UPDATE orders SET status = 'paid', payment_method = $2, payment_transaction_id = $3
         WHERE id = $1 RETURNING id, status, total_cents, currency, created_at`
      : `UPDATE orders SET payment_method = $2, payment_transaction_id = $3
         WHERE id = $1 RETURNING id, status, total_cents, currency, created_at`,
    [order.id, method, payment.transactionId]
  );
  res.json({
    ...updated.rows[0],
    paid_cents: newPaidCents,
    remaining_cents: order.total_cents - newPaidCents,
  });
}));

// ---------- платежи (видят поддержка и администратор) ----------

app.get('/api/payments', auth, wrap(async (req, res) => {
  if (req.user!.role !== 'support' && req.user!.role !== 'admin') {
    return res.status(403).json({ error: 'Платежи видны только поддержке и администратору' });
  }
  // Поддержка видит платежи только по заказам своего региона.
  if (req.user!.role === 'support') {
    const { rows } = await pool.query(
      `SELECT p.*, o.status AS order_status, u.email AS user_email
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       JOIN users u ON u.id = o.user_id
       WHERE o.delivery_region = $1
       ORDER BY p.id DESC`,
      [req.user!.region]
    );
    return res.json(rows);
  }
  const { rows } = await pool.query(
    `SELECT p.*, o.status AS order_status, u.email AS user_email
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN users u ON u.id = o.user_id
     ORDER BY p.id DESC`
  );
  res.json(rows);
}));

// ---------- возврат денег за часть позиций заказа (менеджер или администратор) ----------

app.post('/api/orders/:id/refund', auth, wrap(async (req, res) => {
  const itemIds = req.body?.itemIds;
  if (!Array.isArray(itemIds) || itemIds.length === 0) {
    return res.status(400).json({ error: 'Укажите itemIds — id позиций заказа, за которые возвращается деньги' });
  }

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  const isSameRegionStaff =
    (req.user!.role === 'admin' || req.user!.role === 'manager') && order.delivery_region === req.user!.region;
  if (!isSameRegionStaff) {
    return res.status(403).json({ error: 'Возврат может сделать менеджер или администратор этого региона' });
  }
  if (order.status !== 'pending' && order.status !== 'paid') {
    return res.status(400).json({ error: 'Возврат возможен только для не отменённого и не доставленного заказа' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Позиции заказа на возврат (блокируем строки от параллельных возвратов).
    const { rows: items } = await client.query(
      'SELECT * FROM order_items WHERE order_id = $1 AND id = ANY($2) FOR UPDATE',
      [order.id, itemIds]
    );
    if (items.length !== itemIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Указаны чужие или несуществующие позиции заказа' });
    }
    if (items.some((item: any) => item.refunded)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Некоторые позиции уже возвращены' });
    }

    // Сумма возврата с учётом скидки заказа: скидка распределяется пропорционально стоимости позиций.
    const { rows: sumRows } = await client.query(
      'SELECT COALESCE(SUM(price_cents * qty), 0) AS subtotal_cents FROM order_items WHERE order_id = $1',
      [order.id]
    );
    const subtotalCents = Number(sumRows[0].subtotal_cents);
    let refundCents = 0;
    for (const item of items) {
      const itemCents = item.price_cents * item.qty;
      refundCents += subtotalCents > 0
        ? Math.floor((itemCents * order.total_cents) / subtotalCents)
        : itemCents;
    }

    // По одному заказу может быть несколько возвратов, в сумме не больше оплаченного.
    const { rows: paidRows } = await client.query(
      'SELECT COALESCE(SUM(amount_cents), 0) AS paid_cents FROM payments WHERE order_id = $1',
      [order.id]
    );
    const { rows: refundedRows } = await client.query(
      'SELECT COALESCE(SUM(amount_cents), 0) AS refunded_cents FROM refunds WHERE order_id = $1',
      [order.id]
    );
    const paidCents = Number(paidRows[0].paid_cents);
    const alreadyRefundedCents = Number(refundedRows[0].refunded_cents);
    if (paidCents === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Заказ ещё не оплачен, возвращать нечего' });
    }
    if (alreadyRefundedCents + refundCents > paidCents) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Сумма всех возвратов не может превышать оплаченную сумму заказа' });
    }

    // Возврат распределяется по платежам заказа (старые платежи первыми).
    const { rows: payments } = await client.query(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY id FOR UPDATE',
      [order.id]
    );
    let need = refundCents;
    const distribution: { payment_id: number; amount_cents: number }[] = [];
    for (const p of payments) {
      if (need <= 0) break;
      const remaining = p.amount_cents - p.refunded_cents;
      if (remaining <= 0) continue;
      const take = Math.min(remaining, need);
      await client.query('UPDATE payments SET refunded_cents = refunded_cents + $1 WHERE id = $2', [take, p.id]);
      distribution.push({ payment_id: p.id, amount_cents: take });
      need -= take;

      const refund = p.method === 'paypal'
        ? refundWithPaypalGateway(p.transaction_id, p.currency, `возврат по заказу #${order.id}`)
        : refundWithCardGateway(p.transaction_id, p.currency, `возврат по заказу #${order.id}`);
      if (!refund.success) {
        await client.query('ROLLBACK');
        return res.status(502).json({ error: 'Возврат средств не прошёл' });
      }
    }
    if (need > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Не хватает платежей для возврата' });
    }

    // Возвращённые позиции возвращаются на склад и помечаются как возвращённые.
    for (const item of items) {
      await client.query('UPDATE order_items SET refunded = true WHERE id = $1', [item.id]);
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.qty, item.product_id]);
    }

    const refundRow = await client.query(
      'INSERT INTO refunds (order_id, amount_cents) VALUES ($1, $2) RETURNING id, amount_cents, created_at',
      [order.id, refundCents]
    );
    await client.query('COMMIT');
    res.json({ refund: refundRow.rows[0], distribution });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// ---------- доставка (выставляет статус администратор) ----------

app.post('/api/orders/:id/deliver', auth, adminOnly, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'paid') {
    return res.status(400).json({ error: 'Доставить можно только оплаченный заказ' });
  }
  const updated = await pool.query(
    `UPDATE orders SET status = 'delivered' WHERE id = $1 RETURNING id, status, total_cents, currency, created_at`,
    [order.id]
  );
  res.json(updated.rows[0]);
}));

// ---------- сборка заказа (выставляет менеджер или администратор) ----------

app.post('/api/orders/:id/start-picking', auth, wrap(async (req, res) => {
  if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
    return res.status(403).json({ error: 'Сборку может начать только менеджер или администратор' });
  }
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'paid') {
    return res.status(400).json({ error: 'Сборку можно начать только для оплаченного заказа' });
  }
  if (order.picking_started) {
    return res.status(400).json({ error: 'Сборка уже начата' });
  }
  const updated = await pool.query(
    `UPDATE orders SET picking_started = true WHERE id = $1 RETURNING id, status, picking_started, total_cents, currency, created_at`,
    [order.id]
  );
  res.json(updated.rows[0]);
}));

// ---------- отмена заказа с возвратом денег и остатков ----------

app.post('/api/orders/:id/cancel', auth, wrap(async (req, res) => {
  // Причина отмены передаёт тот, кто отменяет.
  const reason = req.body?.reason;
  if (!reason || typeof reason !== 'string' || !reason.trim()) {
    return res.status(400).json({ error: 'Укажите причину отмены в поле reason' });
  }

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  // Свой заказ отменяет покупатель; чужой — менеджер или администратор того же региона.
  const isOwner = order.user_id === req.user!.id;
  const isSameRegionStaff =
    (req.user!.role === 'admin' || req.user!.role === 'manager') && order.delivery_region === req.user!.region;
  if (!isOwner && !isSameRegionStaff) {
    return res.status(403).json({ error: 'Заказ может отменить только его покупатель либо менеджер/администратор этого региона' });
  }
  if (order.status !== 'pending' && order.status !== 'paid') {
    return res.status(400).json({ error: 'Доставленный или уже отменённый заказ нельзя отменить' });
  }
  // После начала сборки отменить заказ нельзя — ни оплаченный, ни неоплаченный.
  if (order.picking_started) {
    return res.status(400).json({ error: 'Заказ нельзя отменить: сборка уже начата' });
  }

  // Возвращаем ещё не возвращённые деньги по всем успешным платежам через тех же провайдеров,
  // в валюте заказа, с причиной отмены.
  const { rows: paymentRows } = await pool.query(
    'SELECT * FROM payments WHERE order_id = $1 ORDER BY id',
    [order.id]
  );
  for (const p of paymentRows) {
    const remaining = p.amount_cents - p.refunded_cents;
    if (remaining <= 0) continue;
    const refund = p.method === 'paypal'
      ? refundWithPaypalGateway(p.transaction_id, p.currency, reason.trim())
      : refundWithCardGateway(p.transaction_id, p.currency, reason.trim());
    if (!refund.success) {
      return res.status(502).json({ error: 'Возврат средств не прошёл' });
    }
    await pool.query('UPDATE payments SET refunded_cents = refunded_cents + $1 WHERE id = $2', [remaining, p.id]);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE products SET stock = stock + oi.qty
       FROM order_items oi
       WHERE oi.order_id = $1 AND oi.product_id = products.id`,
      [order.id]
    );
    await client.query(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [order.id]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  // Уведомление покупателю (заглушка отправки), с причиной отмены.
  const { rows: userRows } = await pool.query('SELECT email FROM users WHERE id = $1', [order.user_id]);
  const message = paymentRows.length > 0
    ? `Заказ #${order.id} отменён, все платежи возвращены. Причина: ${reason.trim()}`
    : `Заказ #${order.id} отменён. Причина: ${reason.trim()}`;
  notifyUser(userRows[0].email, message);

  res.json({ id: order.id, status: 'cancelled', reason: reason.trim() });
}));

// ---------- список заказов ----------

app.get('/api/orders', auth, wrap(async (req, res) => {
  // Покупатель и поддержка видят только свои заказы,
  // менеджер и администратор — заказы своего региона.
  const isRegionalStaff = req.user!.role === 'admin' || req.user!.role === 'manager';
  const { rows } = await pool.query(
    isRegionalStaff
      ? `SELECT o.*, u.email AS user_email FROM orders o JOIN users u ON u.id = o.user_id
         WHERE o.delivery_region = $1 ORDER BY o.id DESC`
      : `SELECT o.*, u.email AS user_email FROM orders o JOIN users u ON u.id = o.user_id
         WHERE o.user_id = $1 ORDER BY o.id DESC`,
    [isRegionalStaff ? req.user!.region : req.user!.id]
  );
  for (const order of rows) {
    const items = await pool.query(
      'SELECT title, price_cents, qty FROM order_items WHERE order_id = $1',
      [order.id]
    );
    order.items = items.rows;
  }
  res.json(rows);
}));

// ---------- ошибки ----------

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`Сервер запущен на http://localhost:${port}`);
});
