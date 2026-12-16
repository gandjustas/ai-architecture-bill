// Весь сервис в одном файле: маршруты + SQL на месте, без слоёв и паттернов.
import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from './db';

const app = express();
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const port = Number(process.env.PORT) || 3000;
const CURRENCIES = ['RUB', 'USD', 'EUR'];
// минимальная сумма оплаты в валюте заказа (в минимальных единицах: копейки/центы)
const MIN_PAY: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

type Role = 'customer' | 'manager' | 'support' | 'admin';
type AuthUser = { id: number; role: Role };
// содержимое подписанной ссылки одобрения PayPal
type PayPalApproval = { orderId: number; paymentId: number; amountKopecks: number; currency: string };

// чтобы TypeScript знал про req.user
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// ---------- помощники ----------

// async-обработчик, ошибки которого попадают в error-обработчик Express
function wrap(fn: (req: Request, res: Response) => Promise<void>): express.RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

// проверка JWT; auth('admin') / auth('support', 'admin') пропускают любую из перечисленных ролей
function auth(...allowed: Role[]): express.RequestHandler {
  return (req, res, next) => {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!token) {
      res.status(401).json({ error: 'Нужен токен' });
      return;
    }
    try {
      req.user = jwt.verify(token, JWT_SECRET) as AuthUser;
    } catch {
      res.status(401).json({ error: 'Неверный или просроченный токен' });
      return;
    }
    if (allowed.length > 0 && !allowed.includes(req.user.role)) {
      res.status(403).json({ error: `Нужна одна из ролей: ${allowed.join(', ')}` });
      return;
    }
    next();
  };
}

// заглушка платёжного шлюза: денег не касается, просто возвращает ошибку или null (= успех)
function chargeCard(cardNumber: string, amountKopecks: number, currency: string): string | null {
  console.log(`[платёжный шлюз] списание ${amountKopecks} в валюте ${currency} с карты ${cardNumber}`);
  if (!/^\d{16}$/.test(cardNumber)) return 'Номер карты должен состоять из 16 цифр';
  if (cardNumber.startsWith('0000')) return 'Шлюз отклонил карту';
  return null;
}

// заглушки возврата денег: у каждого провайдера свой API, поэтому функция своя
function refundCard(orderId: number, amountKopecks: number, currency: string): string | null {
  console.log(`[платёжный шлюз] возврат ${amountKopecks} в валюте ${currency} по заказу ${orderId} на исходную карту`);
  return null;
}

function refundPaypal(orderId: number, amountKopecks: number, currency: string): string | null {
  console.log(`[paypal] возврат ${amountKopecks} в валюте ${currency} по заказу ${orderId}`);
  return null;
}

// заглушка уведомлений покупателю
function sendNotification(email: string, text: string): void {
  console.log(`[уведомление] письмо на ${email}: ${text}`);
}

// ---------- пользователи ----------

// регистрация: новые пользователи всегда покупатели (админа назначают через SQL, см. README)
app.post('/register', wrap(async (req, res) => {
  const { email, password, region } = req.body as { email?: string; password?: string; region?: string };
  const regionTrimmed = typeof region === 'string' ? region.trim() : '';
  if (!email || !password || !regionTrimmed) {
    res.status(400).json({ error: 'Передайте email, password и регион (region)' });
    return;
  }
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3) RETURNING id, email, role, region',
      [email, passwordHash, regionTrimmed]
    );
    res.status(201).json(rows[0]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Этот email уже занят' });
      return;
    }
    throw e;
  }
}));

app.post('/login', wrap(async (req, res) => {
  const { email, password } = req.body as { email?: string; password?: string };
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email ?? '']);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password ?? '', user.password_hash))) {
    res.status(401).json({ error: 'Неверный email или пароль' });
    return;
  }
  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token });
}));

// ---------- каталог ----------

app.get('/products', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT id, name, price_kopecks, currency, stock FROM products ORDER BY id');
  res.json(rows);
}));

app.post('/products', auth('admin'), wrap(async (req, res) => {
  const { name, priceKopecks, stock, currency } = req.body as
    { name?: string; priceKopecks?: number; stock?: number; currency?: string };
  const bad = (v: number | undefined) => v !== undefined && (!Number.isInteger(v) || v < 0);
  const curr = currency ?? 'RUB';
  if (!name || bad(priceKopecks) || bad(stock) || !CURRENCIES.includes(curr)) {
    res.status(400).json({ error: `Нужны name, priceKopecks, stock (целые >= 0) и currency (${CURRENCIES.join('/')})` });
    return;
  }
  const { rows } = await pool.query(
    'INSERT INTO products (name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, price_kopecks, currency, stock',
    [name, priceKopecks, curr, stock]
  );
  res.status(201).json(rows[0]);
}));

app.patch('/products/:id', auth('admin'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { priceKopecks, stock } = req.body as { priceKopecks?: number; stock?: number };
  const bad = (v: number | undefined) => v !== undefined && (!Number.isInteger(v) || v < 0);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Неверный id товара' });
    return;
  }
  if (bad(priceKopecks) || bad(stock) || (priceKopecks === undefined && stock === undefined)) {
    res.status(400).json({ error: 'Передайте priceKopecks и/или stock (целые числа >= 0)' });
    return;
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  if (priceKopecks !== undefined) {
    params.push(priceKopecks);
    sets.push(`price_kopecks = $${params.length}`);
  }
  if (stock !== undefined) {
    params.push(stock);
    sets.push(`stock = $${params.length}`);
  }
  params.push(id);
  const { rows } = await pool.query(
    `UPDATE products SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING id, name, price_kopecks, stock`,
    params
  );
  if (rows.length === 0) {
    res.status(404).json({ error: 'Товар не найден' });
    return;
  }
  res.json(rows[0]);
}));

// ---------- корзина (своя у каждого пользователя) ----------

app.get('/cart', auth(), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id AS product_id, p.name, p.price_kopecks, p.currency, ci.qty, p.price_kopecks * ci.qty AS sum_kopecks
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1 ORDER BY p.id`,
    [req.user!.id]
  );
  const totalKopecks = rows.reduce((sum, r) => sum + Number(r.sum_kopecks), 0);
  res.json({ currency: rows[0]?.currency ?? null, items: rows, total_kopecks: totalKopecks });
}));

// добавить товар (если он уже в корзине — увеличить количество)
app.post('/cart/items', auth(), wrap(async (req, res) => {
  const productId = Number(req.body.productId);
  const qty = Number(req.body.qty ?? 1);
  if (!Number.isInteger(productId) || !Number.isInteger(qty) || qty < 1) {
    res.status(400).json({ error: 'Нужны productId (целое) и qty (целое >= 1)' });
    return;
  }
  // в корзине нельзя смешивать валюты: сверяем валюту товара с валютой корзины
  const { rows: prodRows } = await pool.query('SELECT currency FROM products WHERE id = $1', [productId]);
  const productCurrency: string | undefined = prodRows[0]?.currency;
  if (!productCurrency) {
    res.status(404).json({ error: 'Товар не найден' });
    return;
  }
  const { rows: cartRows } = await pool.query(
    `SELECT p.currency FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1 LIMIT 1`,
    [req.user!.id]
  );
  if (cartRows[0] && cartRows[0].currency !== productCurrency) {
    res.status(400).json({ error: `В корзине уже есть товар в валюте ${cartRows[0].currency}: в одном заказе нельзя смешивать валюты` });
    return;
  }
  await pool.query(
    `INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, product_id) DO UPDATE SET qty = cart_items.qty + EXCLUDED.qty`,
    [req.user!.id, productId, qty]
  );
  res.status(201).json({ ok: true });
}));

app.delete('/cart/items/:productId', auth(), wrap(async (req, res) => {
  const productId = Number(req.params.productId);
  if (!Number.isInteger(productId)) {
    res.status(400).json({ error: 'Неверный id товара' });
    return;
  }
  await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [req.user!.id, productId]);
  res.json({ ok: true });
}));

// ---------- заказы ----------

// оформить заказ из корзины: списываем остатки и очищаем корзину
app.post('/orders', auth(), wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // регион и адрес доставки покупатель указывает при оформлении
    const deliveryAddress = String(req.body.address ?? '').trim();
    const deliveryRegion = String(req.body.region ?? '').trim();
    if (!deliveryAddress || !deliveryRegion) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Передайте адрес доставки (address) и его регион (region)' });
      return;
    }

    // блокируем строки товаров, чтобы два параллельных заказа не продали один остаток
    const { rows: items } = await client.query(
      `SELECT ci.product_id, ci.qty, p.name, p.price_kopecks, p.currency, p.stock
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1 ORDER BY p.id
       FOR UPDATE OF p`,
      [req.user!.id]
    );

    let problem: string | null = null;
    if (items.length === 0) problem = 'Корзина пуста';
    for (const item of items) {
      if (item.stock < item.qty) problem = `Товара «${item.name}» нет на складе в нужном количестве`;
      // все позиции заказа — в одной валюте (сверяем с первой позицией)
      if (item.currency !== items[0].currency) problem = 'В заказе нельзя смешивать товары в разных валютах';
    }
    if (problem) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: problem });
      return;
    }

    let subtotalKopecks = 0;
    for (const item of items) {
      subtotalKopecks += item.qty * item.price_kopecks;
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [item.qty, item.product_id]);
    }

    // скидки не складываются — применяется большая, но не более 50% суммы.
    // Правило «сумма больше 5000» действует для заказов в рублях
    const promoCode = typeof req.body.promoCode === 'string' ? req.body.promoCode.trim() : '';
    const volumeDiscount = items[0].currency === 'RUB' && subtotalKopecks > 500000
      ? Math.floor(subtotalKopecks * 0.1)
      : 0;
    const promoDiscount = promoCode === 'SALE20' ? Math.floor(subtotalKopecks * 0.2) : 0;
    let discountKopecks = Math.max(volumeDiscount, promoDiscount);
    if (discountKopecks > subtotalKopecks / 2) discountKopecks = Math.floor(subtotalKopecks / 2);
    const totalKopecks = subtotalKopecks - discountKopecks;

    const orderCurrency = items[0].currency as string;
    const { rows } = await client.query(
      'INSERT INTO orders (user_id, total_kopecks, currency, discount_kopecks, delivery_address, delivery_region) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [req.user!.id, totalKopecks, orderCurrency, discountKopecks, deliveryAddress, deliveryRegion]
    );
    const orderId = rows[0].id as number;

    for (const item of items) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, qty, price_kopecks) VALUES ($1, $2, $3, $4)',
        [orderId, item.product_id, item.qty, item.price_kopecks]
      );
    }

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
    await client.query('COMMIT');
    res.status(201).json({
      orderId,
      status: 'new',
      currency: orderCurrency,
      delivery_region: deliveryRegion,
      subtotal_kopecks: subtotalKopecks,
      discount_kopecks: discountKopecks,
      total_kopecks: totalKopecks,
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// покупатель и поддержка видят свои заказы; менеджер и админ — заказы своего региона
app.get('/orders', auth(), wrap(async (req, res) => {
  const seesAll = req.user!.role === 'admin' || req.user!.role === 'manager';
  const { rows } = await pool.query(
    `SELECT o.id, o.user_id, u.email AS customer_email, o.status, o.currency, o.delivery_region, o.total_kopecks, o.created_at,
            json_agg(json_build_object('product_id', p.id, 'name', p.name, 'qty', oi.qty, 'price_kopecks', oi.price_kopecks)) AS items
     FROM orders o
     JOIN users u ON u.id = o.user_id
     JOIN order_items oi ON oi.order_id = o.id
     JOIN products p ON p.id = oi.product_id
     ${seesAll ? 'WHERE o.delivery_region = $1' : 'WHERE o.user_id = $1'}
     GROUP BY o.id, u.email
     ORDER BY o.id DESC`,
    seesAll ? [req.user!.region] : [req.user!.id]
  );
  res.json(rows);
}));

// платежи: админ — все, поддержка — заказов своего региона
app.get('/payments', auth('support', 'admin'), wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT pm.id, pm.order_id, u.email AS customer_email, pm.provider, pm.amount_kopecks,
            pm.status, o.currency, o.delivery_region, pm.created_at
     FROM payments pm
     JOIN orders o ON o.id = pm.order_id
     JOIN users u ON u.id = o.user_id
     ${req.user!.role === 'admin' ? '' : 'WHERE o.delivery_region = $1'}
     ORDER BY pm.id DESC`,
    req.user!.role === 'admin' ? [] : [req.user!.region]
  );
  res.json(rows);
}));

// оплата частями: способ выбирает покупатель — карта или PayPal, amountKopecks — сумма части
app.post('/orders/:id/pay', auth(), wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: 'Неверный id заказа' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // блокируем заказ, чтобы параллельные платежи не превысили сумму
    const { rows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = rows[0];
    if (!order || (req.user!.role !== 'admin' && order.user_id !== req.user!.id)) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Заказ не найден' });
      return;
    }
    if (order.status !== 'new') {
      await client.query('ROLLBACK');
      res.status(400).json({ error: `Доплачивать можно только неоплаченный заказ, сейчас статус: ${order.status}` });
      return;
    }
    // бизнес-правило: заказ меньше 100 RUB (или 2 USD / 2 EUR) оплатить нельзя
    const minPay = MIN_PAY[order.currency] ?? Infinity;
    if (order.total_kopecks < minPay) {
      await client.query('ROLLBACK');
      res.status(400).json({
        error: `Сумма заказа ${order.total_kopecks} ${order.currency} меньше минимальной для оплаты (${minPay / 100} ${order.currency})`,
      });
      return;
    }
    // уже занято успешными и ожидающими платежами; остаток — потолок для нового платежа
    const { rows: paidRows } = await client.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1 AND status IN ('succeeded', 'pending')",
      [orderId]
    );
    const remainingKopecks = order.total_kopecks - Number(paidRows[0].paid);

  // карта: карточный шлюз списывает деньги сразу
  if (req.body.method === 'card') {
    const amount = req.body.amountKopecks === undefined ? remainingKopecks : Number(req.body.amountKopecks);
    if (!Number.isInteger(amount) || amount < 1 || amount > remainingKopecks) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: `Сумма платежа — целое число от 1 до ${remainingKopecks} ${order.currency}, переплата запрещена` });
      return;
    }
    const error = chargeCard(String(req.body.cardNumber ?? ''), amount, order.currency);
    if (error) {
      await client.query('ROLLBACK');
      res.status(402).json({ error });
      return;
    }
    await client.query(
      "INSERT INTO payments (order_id, provider, amount_kopecks) VALUES ($1, 'card', $2)",
      [orderId, amount]
    );
    const { rows: sumRows } = await client.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
      [orderId]
    );
    const paidKopecks = Number(sumRows[0].paid);
    if (paidKopecks >= order.total_kopecks) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1 AND status = 'new'", [orderId]);
    }
    await client.query('COMMIT');
    res.json({
      ok: true,
      orderId,
      paid_kopecks: paidKopecks,
      total_kopecks: order.total_kopecks,
      status: paidKopecks >= order.total_kopecks ? 'paid' : 'new',
    });
    return;
  }

  // PayPal: другой API — создаётся платёж (pending), покупатель одобряет его по ссылке
  if (req.body.method === 'paypal') {
    const amount = req.body.amountKopecks === undefined ? remainingKopecks : Number(req.body.amountKopecks);
    if (!Number.isInteger(amount) || amount < 1 || amount > remainingKopecks) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: `Сумма платежа — целое число от 1 до ${remainingKopecks} ${order.currency}, переплата запрещена` });
      return;
    }
    const { rows: payRows } = await client.query(
      "INSERT INTO payments (order_id, provider, amount_kopecks) VALUES ($1, 'paypal', $2) RETURNING id",
      [orderId, amount]
    );
    await client.query('COMMIT');
    const approvalToken = jwt.sign(
      { kind: 'paypal-approval', paymentId: payRows[0].id, orderId, amountKopecks: amount, currency: order.currency },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
    // ссылка ведёт на наш же сервер — это и есть заглушка страницы PayPal
    const approvalUrl = `http://localhost:${port}/paypal/approve?token=${approvalToken}`;
    console.log(`[paypal] создан платёж на ${amount} (${order.currency}), ссылка для одобрения: ${approvalUrl}`);
    res.status(201).json({
      approvalUrl,
      message: 'Перейдите по ссылке и одобрите платёж — часть суммы будет зачислена',
    });
    return;
  }

  await client.query('ROLLBACK');
  res.status(400).json({ error: "method должен быть 'card' или 'paypal'" });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// страница-заглушка PayPal: покупатель одобряет платёж (или отклоняет с ?decline=1).
// Без JWT-авторизации: формально это страница PayPal, а не нашего сервиса
app.get('/paypal/approve', wrap(async (req, res) => {
  let payload: PayPalApproval;
  try {
    payload = jwt.verify(String(req.query.token ?? ''), JWT_SECRET) as PayPalApproval;
  } catch {
    res.status(400).json({ error: 'Неверная или просроченная ссылка одобрения' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (req.query.decline) {
      // покупатель передумал: ожидающий платёж просто удаляется
      await client.query("DELETE FROM payments WHERE id = $1 AND status = 'pending'", [payload.paymentId]);
      await client.query('COMMIT');
      console.log(`[paypal] покупатель отклонил платёж по заказу ${payload.orderId}`);
      res.status(402).json({ error: 'Платёж отклонён в PayPal, заказ остался неоплаченным' });
      return;
    }
    console.log(`[paypal] платёж на ${payload.amountKopecks} (${payload.currency}) по заказу ${payload.orderId} одобрен`);
    // платёж становится успешным
    const approved = await client.query(
      "UPDATE payments SET status = 'succeeded' WHERE id = $1 AND status = 'pending' RETURNING order_id",
      [payload.paymentId]
    );
    if (approved.rowCount === 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Платёж уже обработан или отменён' });
      return;
    }
    // блокируем заказ и проверяем переплату
    const { rows: orderRows } = await client.query(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [payload.orderId]
    );
    const order = orderRows[0];
    const { rows: sumRows } = await client.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'",
      [payload.orderId]
    );
    const paidKopecks = Number(sumRows[0].paid);
    if (!order || order.status !== 'new' || paidKopecks > order.total_kopecks) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Переплата запрещена: платёж не принят' });
      return;
    }
    if (paidKopecks >= order.total_kopecks) {
      await client.query("UPDATE orders SET status = 'paid' WHERE id = $1 AND status = 'new'", [payload.orderId]);
    }
    await client.query('COMMIT');
    res.json({
      ok: true,
      orderId: payload.orderId,
      paid_kopecks: paidKopecks,
      total_kopecks: order.total_kopecks,
      status: paidKopecks >= order.total_kopecks ? 'paid' : 'new',
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// отмена заказа: неоплаченного — просто, оплаченного — с возвратом денег тому же
// провайдеру, которым платили. Доставленный или начатый сборкой — нельзя.
// Отменить может владелец или администратор — менеджер и поддержка не могут
app.post('/orders/:id/cancel', auth(), wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: 'Неверный id заказа' });
    return;
  }
  // причину отмены передаёт тот, кто отменяет — она попадёт в возврат и уведомление
  const reason = String(req.body.reason ?? '').trim();
  if (!reason) {
    res.status(400).json({ error: 'Передайте причину отмены (reason)' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT o.*, u.email AS customer_email
       FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 FOR UPDATE`,
      [orderId]
    );
    const order = rows[0];
    // отменить может владелец; менеджер или админ — только заказ своего региона
    const u = req.user!;
    const canCancel = order.user_id === u.id
      || ((u.role === 'admin' || u.role === 'manager') && order.delivery_region === u.region);
    if (!canCancel) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Заказ не найден' });
      return;
    }
    if (order.status === 'delivered') {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Доставленный заказ отменить нельзя' });
      return;
    }
    // сборка началась — нельзя отменить ни оплаченный, ни неоплаченный заказ
    if (order.picking_started_at) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Сборка заказа уже началась, отменить нельзя' });
      return;
    }
    if (order.status !== 'new' && order.status !== 'paid') {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Заказ уже отменён' });
      return;
    }

    // возврат всех успешных платежей — каждому через его провайдера
    let refunded = false;
    let refundedKopecks = 0;
    const { rows: paidPayments } = await client.query(
      "SELECT id, provider, amount_kopecks FROM payments WHERE order_id = $1 AND status = 'succeeded' FOR UPDATE",
      [orderId]
    );
    for (const payment of paidPayments) {
      const provider = payment.provider === 'paypal' ? refundPaypal : refundCard;
      const refundError = provider(orderId, payment.amount_kopecks, order.currency);
      if (refundError) {
        await client.query('ROLLBACK');
        res.status(402).json({ error: refundError });
        return;
      }
      await client.query(
        'INSERT INTO refunds (order_id, payment_id, provider, amount_kopecks, reason) VALUES ($1, $2, $3, $4, $5)',
        [orderId, payment.id, payment.provider, payment.amount_kopecks, reason]
      );
      refunded = true;
      refundedKopecks += payment.amount_kopecks;
    }
    await client.query(
      "UPDATE payments SET status = 'refunded' WHERE order_id = $1 AND status = 'succeeded'",
      [orderId]
    );
    // незавершённые платежи PayPal просто удаляются — деньги не списывались
    await client.query("DELETE FROM payments WHERE order_id = $1 AND status = 'pending'", [orderId]);

    // остатки возвращаются на склад
    const { rows: items } = await client.query(
      'SELECT product_id, qty FROM order_items WHERE order_id = $1',
      [orderId]
    );
    for (const item of items) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.qty, item.product_id]);
    }
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]);
    await client.query('COMMIT');

    // уведомление покупателю (заглушка)
    const message = refunded
      ? `Заказ ${orderId} отменён, возврат ${refundedKopecks} (${order.currency}). Причина: ${reason}`
      : `Заказ ${orderId} отменён до оплаты. Причина: ${reason}`;
    sendNotification(order.customer_email, message);

    res.json({ ok: true, orderId, status: 'cancelled', refunded, refunded_kopecks: refundedKopecks, reason });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// пометить заказ доставленным: только админ и только оплаченный
app.post('/orders/:id/deliver', auth('admin'), wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: 'Неверный id заказа' });
    return;
  }
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) {
    res.status(404).json({ error: 'Заказ не найден' });
    return;
  }
  if (order.status !== 'paid') {
    res.status(400).json({ error: `Доставить можно только оплаченный заказ, сейчас статус: ${order.status}` });
    return;
  }
  const updated = await pool.query("UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid'", [orderId]);
  if (updated.rowCount === 0) {
    res.status(409).json({ error: 'Заказ уже доставлен или отменён' });
    return;
  }
  res.json({ ok: true, orderId, status: 'delivered' });
}));

// отметить начало сборки заказа: менеджер или админ.
// С этого момента заказ нельзя отменить — ни оплаченный, ни неоплаченный
app.post('/orders/:id/pick', auth('manager', 'admin'), wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: 'Неверный id заказа' });
    return;
  }
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const order = rows[0];
  if (!order) {
    res.status(404).json({ error: 'Заказ не найден' });
    return;
  }
  if (order.picking_started_at) {
    res.status(400).json({ error: 'Сборка уже начата' });
    return;
  }
  if (order.status !== 'new' && order.status !== 'paid') {
    res.status(400).json({ error: `Сборку можно начать только для неоплаченного или оплаченного заказа, сейчас статус: ${order.status}` });
    return;
  }
  const updated = await pool.query(
    "UPDATE orders SET picking_started_at = now() WHERE id = $1 AND picking_started_at IS NULL AND status IN ('new', 'paid')",
    [orderId]
  );
  if (updated.rowCount === 0) {
    res.status(409).json({ error: 'Сборка уже начата или заказ нельзя собрать' });
    return;
  }
  res.json({ ok: true, orderId, pickingStarted: true });
}));

// возврат денег за часть позиций без отмены заказа: менеджер или админ своего региона.
// Сумма считается по позициям с учётом скидки заказа и распределяется по платежам,
// суммарно не больше оплаченного; позиции возвращаются на склад
app.post('/orders/:id/refund', auth('manager', 'admin'), wrap(async (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId)) {
    res.status(400).json({ error: 'Неверный id заказа' });
    return;
  }
  const reason = String(req.body.reason ?? '').trim();
  if (!reason) {
    res.status(400).json({ error: 'Передайте причину возврата (reason)' });
    return;
  }
  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  const items: { productId: number; qty: number }[] = [];
  for (const raw of rawItems) {
    const productId = Number(raw?.productId);
    const qty = Number(raw?.qty);
    if (!Number.isInteger(productId) || !Number.isInteger(qty) || qty < 1) {
      res.status(400).json({ error: 'Каждая позиция — {productId, qty}: целые числа, qty >= 1' });
      return;
    }
    items.push({ productId, qty });
  }
  if (items.length === 0) {
    res.status(400).json({ error: 'Передайте возвращаемые позиции (items)' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: orderRows } = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = orderRows[0];
    if (!order || order.delivery_region !== req.user!.region) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Заказ не найден' });
      return;
    }
    if (order.status !== 'paid' && order.status !== 'delivered') {
      await client.query('ROLLBACK');
      res.status(400).json({ error: `Возвращать можно только по оплаченному или доставленному заказу, сейчас статус: ${order.status}` });
      return;
    }

    const { rows: subtotalRows } = await client.query(
      'SELECT COALESCE(SUM(qty * price_kopecks), 0) AS subtotal FROM order_items WHERE order_id = $1',
      [orderId]
    );
    const subtotalKopecks = Number(subtotalRows[0].subtotal);

    // проверяем позиции и считаем возврат: доля скидки пропорциональна возвращаемой части
    let refundKopecks = 0;
    const refundedItems: { productId: number; qty: number }[] = [];
    for (const item of items) {
      const { rows: lineRows } = await client.query(
        'SELECT qty, refunded_qty, price_kopecks FROM order_items WHERE order_id = $1 AND product_id = $2 FOR UPDATE',
        [orderId, item.productId]
      );
      const line = lineRows[0];
      const available = line ? line.qty - line.refunded_qty : 0;
      if (!line || item.qty > available) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: `Позицию ${item.productId} можно вернуть максимум ${available} шт.` });
        return;
      }
      const lineMoney = item.qty * line.price_kopecks;
      const discountShare = subtotalKopecks > 0
        ? Math.floor(lineMoney * order.discount_kopecks / subtotalKopecks)
        : 0;
      refundKopecks += lineMoney - discountShare;
      refundedItems.push({ productId: item.productId, qty: item.qty });
    }

    // распределяем возврат по платежам: старые сначала, из каждого не больше его суммы
    const { rows: pays } = await client.query(
      `SELECT p.id, p.provider, p.amount_kopecks,
              COALESCE((SELECT SUM(r.amount_kopecks) FROM refunds r WHERE r.payment_id = p.id), 0) AS refunded
       FROM payments p WHERE p.order_id = $1 AND p.status = 'succeeded' ORDER BY p.id`,
      [orderId]
    );
    let remaining = refundKopecks;
    const parts: { paymentId: number; provider: string; amount: number }[] = [];
    for (const pay of pays) {
      if (remaining <= 0) break;
      const availableOnPay = pay.amount_kopecks - Number(pay.refunded);
      const part = Math.min(remaining, availableOnPay);
      if (part > 0) {
        parts.push({ paymentId: pay.id, provider: pay.provider, amount: part });
        remaining -= part;
      }
    }
    if (remaining > 0) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Сумма возврата больше оплаченной по заказу' });
      return;
    }

    // деньги возвращаются через провайдера каждого платежа
    for (const part of parts) {
      const provider = part.provider === 'paypal' ? refundPaypal : refundCard;
      const refundError = provider(orderId, part.amount, order.currency);
      if (refundError) {
        await client.query('ROLLBACK');
        res.status(402).json({ error: refundError });
        return;
      }
      await client.query(
        'INSERT INTO refunds (order_id, payment_id, provider, amount_kopecks, reason) VALUES ($1, $2, $3, $4, $5)',
        [orderId, part.paymentId, part.provider, part.amount, reason]
      );
    }

    // позиции возвращаются на склад
    for (const item of refundedItems) {
      await client.query(
        'UPDATE order_items SET refunded_qty = refunded_qty + $1 WHERE order_id = $2 AND product_id = $3',
        [item.qty, orderId, item.productId]
      );
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [item.qty, item.productId]);
    }

    await client.query('COMMIT');
    sendNotification(
      order.customer_email,
      `По заказу ${orderId} сделан возврат ${refundKopecks} (${order.currency}). Причина: ${reason}`
    );
    res.json({ ok: true, orderId, refunded_kopecks: refundKopecks, items: refundedItems, reason });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// ---------- запуск ----------

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

app.listen(port, () => {
  console.log(`Слушаю http://localhost:${port}`);
});
