import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { pool } from './db';

// обёртка для async-обработчиков: ошибки уходят в error middleware
type Handler = (req: Request, res: Response) => Promise<void>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch(next);

interface UserRow {
  id: number;
  email: string;
  role: 'buyer' | 'admin' | 'manager' | 'support';
  region: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserRow;
    }
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), candidate);
}

// middleware: читает Bearer-токен и кладёт пользователя в req.user
async function auth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    res.status(401).json({ error: 'not authorized' });
    return;
  }
  const result = await pool.query(
    'SELECT id, email, role, region FROM users WHERE session_token = $1',
    [token]
  );
  if (result.rows.length === 0) {
    res.status(401).json({ error: 'not authorized' });
    return;
  }
  req.user = result.rows[0];
  next();
}

function requireAdmin(req: Request, res: Response): boolean {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'admin required' });
    return false;
  }
  return true;
}

// все заказы видят администратор и менеджер
function seesAllOrders(role: string): boolean {
  return role === 'admin' || role === 'manager';
}

// минимальная сумма оплаты в копейках валюты заказа
const MIN_PAYMENT_CENTS: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };

// порог «сумма больше 5000 рублей» в копейках валюты заказа (эквивалент 5000 RUB = 50 USD/EUR)
const BIG_ORDER_THRESHOLD_CENTS: Record<string, number> = { RUB: 500000, USD: 5000, EUR: 5000 };

// расчёт скидки: 10% для больших заказов, 20% по промокоду SALE20,
// скидки не складываются (берётся большая), но не больше 50% суммы
function calcDiscount(subtotal: number, currency: string, promo: string): { discount: number; percent: number } {
  let percent = 0;
  if (subtotal > BIG_ORDER_THRESHOLD_CENTS[currency]) percent = 10;
  if (promo === 'SALE20') percent = Math.max(percent, 20);
  let discount = Math.floor((subtotal * percent) / 100);
  discount = Math.min(discount, Math.floor(subtotal / 2));
  return { discount, percent };
}

function checkMinPayment(order: { total_cents: number; currency: string }, res: Response): boolean {
  const min = MIN_PAYMENT_CENTS[order.currency];
  if (order.total_cents < min) {
    res.status(400).json({ error: `order total is below minimum payment: ${min} ${order.currency}` });
    return false;
  }
  return true;
}

export const app = express();
app.use(express.json());

// ---------- регистрация и вход ----------

app.post(
  '/api/auth/register',
  h(async (req, res) => {
    const { email, password, role } = req.body || {};
    if (!email || !password || typeof password !== 'string' || password.length < 4) {
      res.status(400).json({ error: 'email and password (min 4 chars) required' });
      return;
    }
    const userRole = role === undefined ? 'buyer' : role;
    if (!['buyer', 'admin', 'manager', 'support'].includes(userRole)) {
      res.status(400).json({ error: 'role must be one of buyer, admin, manager, support' });
      return;
    }
    const region = typeof (req.body || {}).region === 'string' ? (req.body || {}).region.trim() : null;
    try {
      const result = await pool.query(
        'INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, role',
        [email, hashPassword(password), userRole, region || null]
      );
      res.status(201).json({ id: result.rows[0].id, role: result.rows[0].role });
    } catch (e: any) {
      if (e.code === '23505') {
        res.status(409).json({ error: 'email already exists' });
        return;
      }
      throw e;
    }
  })
);

app.post(
  '/api/auth/login',
  h(async (req, res) => {
    const { email, password } = req.body || {};
    const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (result.rows.length === 0 || !verifyPassword(String(password || ''), result.rows[0].password_hash)) {
      res.status(401).json({ error: 'invalid credentials' });
      return;
    }
    const token = crypto.randomBytes(24).toString('hex');
    await pool.query('UPDATE users SET session_token = $1 WHERE id = $2', [token, result.rows[0].id]);
    res.json({ token, role: result.rows[0].role });
  })
);

// ---------- каталог товаров ----------

app.get(
  '/api/products',
  h(async (_req, res) => {
    const result = await pool.query('SELECT id, name, price_cents, currency, stock FROM products ORDER BY id');
    res.json(result.rows);
  })
);

app.post(
  '/api/products',
  auth,
  h(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { name, price_cents, stock } = req.body || {};
    const currency = (req.body || {}).currency || 'RUB';
    if (!['RUB', 'USD', 'EUR'].includes(currency)) {
      res.status(400).json({ error: 'currency must be one of RUB, USD, EUR' });
      return;
    }
    if (!name || !Number.isInteger(price_cents) || price_cents < 0 || !Number.isInteger(stock) || stock < 0) {
      res.status(400).json({ error: 'name, price_cents (int >= 0) and stock (int >= 0) required' });
      return;
    }
    const result = await pool.query(
      'INSERT INTO products (name, price_cents, currency, stock) VALUES ($1, $2, $3, $4) RETURNING id, name, price_cents, currency, stock',
      [name, price_cents, currency, stock]
    );
    res.status(201).json(result.rows[0]);
  })
);

// ---------- корзина ----------

app.get(
  '/api/cart',
  auth,
  h(async (req, res) => {
    const result = await pool.query(
      `SELECT p.id AS product_id, p.name, p.price_cents, p.currency, p.stock, c.quantity
       FROM cart_items c JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 ORDER BY p.id`,
      [req.user!.id]
    );
    res.json(result.rows);
  })
);

// добавить/обновить количество товара в корзине
app.post(
  '/api/cart',
  auth,
  h(async (req, res) => {
    const { product_id, quantity } = req.body || {};
    if (!Number.isInteger(product_id) || !Number.isInteger(quantity) || quantity < 1) {
      res.status(400).json({ error: 'product_id and quantity (int >= 1) required' });
      return;
    }
    const product = await pool.query('SELECT id, stock FROM products WHERE id = $1', [product_id]);
    if (product.rows.length === 0) {
      res.status(404).json({ error: 'product not found' });
      return;
    }
    if (quantity > product.rows[0].stock) {
      res.status(400).json({ error: 'not enough stock' });
      return;
    }
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = $3`,
      [req.user!.id, product_id, quantity]
    );
    res.json({ product_id, quantity });
  })
);

app.delete(
  '/api/cart/:productId',
  auth,
  h(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
      req.user!.id,
      Number(req.params.productId),
    ]);
    res.status(204).end();
  })
);

// ---------- заказы ----------

// оформление заказа из корзины со списанием остатков
app.post(
  '/api/orders',
  auth,
  h(async (req, res) => {
    // адрес доставки указывает покупатель; регион доставки берётся из адреса
    const address = (req.body || {}).address;
    const deliveryRegion =
      address && typeof address.region === 'string' ? address.region.trim() : '';
    if (!deliveryRegion) {
      res.status(400).json({ error: 'delivery address with region required' });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cart = await client.query(
        `SELECT c.product_id, c.quantity, p.name, p.price_cents, p.currency
         FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1 ORDER BY p.id FOR UPDATE OF c`,
        [req.user!.id]
      );
      if (cart.rows.length === 0) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'cart is empty' });
        return;
      }
      // в одном заказе нельзя смешивать товары в разных валютах
      const currencies = new Set(cart.rows.map((r: any) => r.currency));
      if (currencies.size > 1) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'cannot mix currencies in one order' });
        return;
      }
      const orderCurrency = cart.rows[0].currency;
      let total = 0;
      for (const item of cart.rows) {
        // списываем остаток атомарно: если остатка не хватает — 0 обновлённых строк
        const updated = await client.query(
          'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1',
          [item.quantity, item.product_id]
        );
        if (updated.rowCount === 0) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: `not enough stock for product ${item.product_id}` });
          return;
        }
        total += item.price_cents * item.quantity;
      }
      // скидка: промокод вводит покупатель при оформлении
      const promo = String((req.body || {}).promo_code || '').trim().toUpperCase();
      const { discount } = calcDiscount(total, orderCurrency, promo);
      const order = await client.query(
        "INSERT INTO orders (user_id, total_cents, currency, subtotal_cents, discount_cents, promo_code, delivery_region, delivery_address) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, status, total_cents, currency, subtotal_cents, discount_cents, promo_code, delivery_region, created_at",
        [req.user!.id, total - discount, orderCurrency, total, discount, promo || null, deliveryRegion, JSON.stringify(address)]
      );
      for (const item of cart.rows) {
        await client.query(
          'INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES ($1, $2, $3, $4)',
          [order.rows[0].id, item.product_id, item.quantity, item.price_cents]
        );
      }
      await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user!.id]);
      await client.query('COMMIT');
      res.status(201).json(order.rows[0]);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  })
);

// оплата заказа: целиком или частями, разными способами.
// заказ считается оплаченным, когда сумма успешных платежей >= суммы заказа;
// переплата запрещена. amount_cents не указан — платится остаток.
async function processPayment(req: Request, res: Response, method: 'card' | 'paypal'): Promise<void> {
  const order = await pool.query('SELECT * FROM orders WHERE id = $1', [Number(req.params.id)]);
  if (order.rows.length === 0) {
    res.status(404).json({ error: 'order not found' });
    return;
  }
  if (order.rows[0].user_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  if (order.rows[0].status !== 'pending') {
    res.status(409).json({ error: `order is already ${order.rows[0].status}` });
    return;
  }
  if (!checkMinPayment(order.rows[0], res)) return;

  const sumResult = await pool.query(
    'SELECT COALESCE(SUM(amount_cents), 0)::int AS paid FROM payments WHERE order_id = $1',
    [order.rows[0].id]
  );
  const paidSum: number = sumResult.rows[0].paid;
  const remaining = order.rows[0].total_cents - paidSum;

  let amount = (req.body || {}).amount_cents;
  if (amount === undefined) amount = remaining;
  if (!Number.isInteger(amount) || amount <= 0) {
    res.status(400).json({ error: 'amount_cents (int > 0) required' });
    return;
  }
  if (amount > remaining) {
    res.status(400).json({ error: 'overpayment is forbidden' });
    return;
  }

  // заглушки провайдеров: карточный шлюз и PayPal
  if (method === 'card') {
    const card = String((req.body || {}).card || '').replace(/\D/g, '');
    if (card.length !== 16) {
      res.status(400).json({ error: 'card number (16 digits) required' });
      return;
    }
    if (card.endsWith('0002')) {
      res.status(402).json({ error: 'payment declined' });
      return;
    }
  } else {
    const email = String((req.body || {}).paypal_email || '');
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
      res.status(400).json({ error: 'paypal_email required' });
      return;
    }
    if (email.toLowerCase().startsWith('decline@')) {
      res.status(402).json({ error: 'paypal payment declined' });
      return;
    }
  }

  await pool.query(
    'INSERT INTO payments (order_id, method, amount_cents, currency) VALUES ($1, $2, $3, $4)',
    [order.rows[0].id, method, amount, order.rows[0].currency]
  );
  const newPaid = paidSum + amount;
  let orderStatus = 'pending';
  if (newPaid >= order.rows[0].total_cents) {
    await pool.query("UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1", [
      order.rows[0].id,
    ]);
    orderStatus = 'paid';
  }
  res.json({
    order_id: order.rows[0].id,
    method,
    amount_cents: amount,
    currency: order.rows[0].currency,
    paid_total: newPaid,
    order_total: order.rows[0].total_cents,
    order_status: orderStatus,
  });
}

// оплата картой через заглушку платёжного шлюза:
// карта, оканчивающаяся на 0002, отклоняется, остальные — успешны
app.post(
  '/api/orders/:id/pay',
  auth,
  h(async (req, res) => {
    await processPayment(req, res, 'card');
  })
);

// оплата через PayPal (отдельный API-стиль, заглушка):
// paypal_email с префиксом "decline@" отклоняется, остальные — успешны
app.post(
  '/api/orders/:id/paypal',
  auth,
  h(async (req, res) => {
    await processPayment(req, res, 'paypal');
  })
);

// менеджер или администратор отмечает, что сборка заказа началась
// после начала сборки отменить заказ нельзя (ни оплаченный, ни неоплаченный)
app.post(
  '/api/orders/:id/start-assembly',
  auth,
  h(async (req, res) => {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
      res.status(403).json({ error: 'admin or manager required' });
      return;
    }
    const updated = await pool.query(
      "UPDATE orders SET assembly_started = true WHERE id = $1 AND assembly_started = false AND status IN ('pending', 'paid') RETURNING id, status, assembly_started",
      [Number(req.params.id)]
    );
    if (updated.rows.length === 0) {
      res.status(409).json({ error: 'assembly cannot be started for this order' });
      return;
    }
    res.json(updated.rows[0]);
  })
);

// администратор отмечает заказ доставленным (после доставки отменить нельзя)
app.post(
  '/api/orders/:id/deliver',
  auth,
  h(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const updated = await pool.query(
      "UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid' RETURNING id, status",
      [Number(req.params.id)]
    );
    if (updated.rows.length === 0) {
      res.status(409).json({ error: 'only paid orders can be delivered' });
      return;
    }
    res.json(updated.rows[0]);
  })
);

// заглушки провайдеров: возврат каждого платежа в валюте заказа тем же способом, которым платили
interface RefundPayment {
  amount_cents: number;
  currency: string;
}

async function refundViaCard(payment: RefundPayment): Promise<{ status: string; currency: string }> {
  // заглушка карточного шлюза: возврат на карту в валюте заказа
  return { status: 'refunded', currency: payment.currency };
}

async function refundViaPaypal(payment: RefundPayment): Promise<{ status: string; currency: string }> {
  // заглушка PayPal: возврат в валюте заказа
  return { status: 'refunded', currency: payment.currency };
}

const refundProviders: Record<string, (payment: RefundPayment) => Promise<{ status: string; currency: string }>> = {
  card: refundViaCard,
  paypal: refundViaPaypal,
};

// заглушка отправки уведомления покупателю
async function sendNotification(userId: number, message: string): Promise<void> {
  await pool.query('INSERT INTO notifications (user_id, message) VALUES ($1, $2)', [userId, message]);
}

// отмена заказа: возврат остатков на склад, а для оплаченного — ещё и возврат денег
app.post(
  '/api/orders/:id/cancel',
  auth,
  h(async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [
        Number(req.params.id),
      ]);
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'order not found' });
        return;
      }
      const order = locked.rows[0];
      // отменить может владелец заказа, либо менеджер/админ того же региона
      const isSameRegionStaff =
        (req.user!.role === 'admin' || req.user!.role === 'manager') &&
        order.delivery_region === req.user!.region;
      if (order.user_id !== req.user!.id && !isSameRegionStaff) {
        await client.query('ROLLBACK');
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      // причина отмены передаёт тот, кто отменяет
      const reason = String((req.body || {}).reason || '').trim();
      if (!reason) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'cancellation reason required' });
        return;
      }
      if (order.assembly_started) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'cannot cancel: assembly already started' });
        return;
      }
      if (order.status !== 'pending' && order.status !== 'paid') {
        await client.query('ROLLBACK');
        res.status(409).json({ error: `order is already ${order.status}` });
        return;
      }
      // возврат всех успешных платежей через тех же провайдеров
      const payments = await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [
        order.id,
      ]);
      const refunds: Array<{ status: string; currency: string; method: string; amount_cents: number; reason: string }> = [];
      for (const payment of payments.rows) {
        const provider = refundProviders[payment.method];
        if (!provider) {
          await client.query('ROLLBACK');
          res.status(500).json({ error: 'unknown payment method' });
          return;
        }
        const result = await provider(payment);
        refunds.push({ ...result, method: payment.method, amount_cents: payment.amount_cents, reason });
        await client.query(
          'INSERT INTO refunds (order_id, method, amount_cents, currency, reason) VALUES ($1, $2, $3, $4, $5)',
          [order.id, payment.method, payment.amount_cents, payment.currency, reason]
        );
      }
      // возврат остатков на склад
      const items = await client.query('SELECT product_id, quantity FROM order_items WHERE order_id = $1', [
        order.id,
      ]);
      for (const item of items.rows) {
        await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [
          item.quantity,
          item.product_id,
        ]);
      }
      const updated = await client.query(
        "UPDATE orders SET status = 'cancelled' WHERE id = $1 RETURNING id, status, total_cents",
        [order.id]
      );
      await client.query('COMMIT');
      // уведомление покупателю (заглушка) — после успешной отмены
      const refundedSum = refunds.reduce((s, r) => s + r.amount_cents, 0);
      await sendNotification(
        order.user_id,
        `Заказ #${order.id} отменён (причина: ${reason})${refunds.length ? `, возвращено платежей: ${refunds.length} на сумму ${refundedSum} ${refunds[0].currency}` : ''}`
      );
      res.json({ ...updated.rows[0], refunds });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  })
);

// менеджер или администратор своего региона возвращает деньги за часть позиций заказа,
// не отменяя его. Сумма считается по возвращаемым позициям с учётом скидки заказа;
// возврат распределяется по успешным платежам заказа; возвращённые позиции — на склад
app.post(
  '/api/orders/:id/refund',
  auth,
  h(async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [
        Number(req.params.id),
      ]);
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'order not found' });
        return;
      }
      const order = locked.rows[0];
      const isSameRegionStaff =
        (req.user!.role === 'admin' || req.user!.role === 'manager') &&
        order.delivery_region === req.user!.region;
      if (!isSameRegionStaff) {
        await client.query('ROLLBACK');
        res.status(403).json({ error: 'admin or manager of the same region required' });
        return;
      }
      if (order.status !== 'paid') {
        await client.query('ROLLBACK');
        res.status(409).json({ error: `only paid orders can be refunded, order is ${order.status}` });
        return;
      }

      // валидируем позиции и считаем сумму по ним до скидки
      const items = (req.body || {}).items;
      if (!Array.isArray(items) || items.length === 0) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'items (non-empty array of {product_id, quantity}) required' });
        return;
      }
      let itemSum = 0;
      const validated: Array<{ item_id: number; product_id: number; quantity: number }> = [];
      for (const it of items) {
        const productId = it && it.product_id;
        const quantity = it && it.quantity;
        if (!Number.isInteger(productId) || !Number.isInteger(quantity) || quantity < 1) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'each item must have product_id and quantity (int >= 1)' });
          return;
        }
        const orderItem = await client.query(
          'SELECT * FROM order_items WHERE order_id = $1 AND product_id = $2',
          [order.id, productId]
        );
        if (orderItem.rows.length === 0) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: `product ${productId} is not in this order` });
          return;
        }
        const available = orderItem.rows[0].quantity - orderItem.rows[0].refunded_quantity;
        if (quantity > available) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: `cannot refund more than ordered for product ${productId}` });
          return;
        }
        validated.push({ item_id: orderItem.rows[0].id, product_id: productId, quantity });
        itemSum += orderItem.rows[0].price_cents * quantity;
      }

      // сумма возврата с учётом скидки заказа (пропорция total/subtotal)
      const amount = Math.floor((itemSum * order.total_cents) / order.subtotal_cents);

      // в сумме возвраты не могут превышать оплаченное
      const paidSum = (
        await client.query('SELECT COALESCE(SUM(amount_cents), 0)::int AS paid FROM payments WHERE order_id = $1', [
          order.id,
        ])
      ).rows[0].paid;
      const refundedSum = (
        await client.query('SELECT COALESCE(SUM(amount_cents), 0)::int AS refunded FROM refunds WHERE order_id = $1', [
          order.id,
        ])
      ).rows[0].refunded;
      if (refundedSum + amount > paidSum) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'refund exceeds paid amount' });
        return;
      }

      const reason = String((req.body || {}).reason || '').trim();
      const refundRow = await client.query(
        'INSERT INTO refunds (order_id, amount_cents, currency, reason) VALUES ($1, $2, $3, $4) RETURNING id',
        [order.id, amount, order.currency, reason]
      );

      // распределяем возврат по успешным платежам заказа (в порядке их совершения)
      const payments = await client.query('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [order.id]);
      let left = amount;
      const allocations: Array<{ payment_id: number; method: string; amount_cents: number }> = [];
      for (const payment of payments.rows) {
        if (left <= 0) break;
        const allocated = (
          await client.query(
            'SELECT COALESCE(SUM(amount_cents), 0)::int AS a FROM refund_allocations WHERE payment_id = $1',
            [payment.id]
          )
        ).rows[0].a;
        const remaining = payment.amount_cents - allocated;
        const share = Math.min(remaining, left);
        if (share <= 0) continue;
        const provider = refundProviders[payment.method];
        if (!provider) {
          await client.query('ROLLBACK');
          res.status(500).json({ error: 'unknown payment method' });
          return;
        }
        await provider({ amount_cents: share, currency: payment.currency });
        await client.query(
          'INSERT INTO refund_allocations (refund_id, payment_id, amount_cents, method) VALUES ($1, $2, $3, $4)',
          [refundRow.rows[0].id, payment.id, share, payment.method]
        );
        allocations.push({ payment_id: payment.id, method: payment.method, amount_cents: share });
        left -= share;
      }

      // возвращённые позиции — на склад
      for (const v of validated) {
        await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [v.quantity, v.product_id]);
        await client.query('UPDATE order_items SET refunded_quantity = refunded_quantity + $1 WHERE id = $2', [
          v.quantity,
          v.item_id,
        ]);
      }

      await client.query('COMMIT');
      res.json({
        order_id: order.id,
        amount_cents: amount,
        currency: order.currency,
        reason,
        items: validated,
        allocations,
      });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  })
);

// покупатель видит свои заказы; менеджер и администратор — заказы своего региона
app.get(
  '/api/orders',
  auth,
  h(async (req, res) => {
    const result =
      seesAllOrders(req.user!.role)
        ? await pool.query(
            `SELECT o.id, o.user_id, u.email, o.status, o.total_cents, o.currency, o.subtotal_cents, o.discount_cents, o.delivery_region, o.assembly_started, o.created_at, o.paid_at
             FROM orders o JOIN users u ON u.id = o.user_id
             WHERE o.delivery_region = $1 ORDER BY o.id`,
            [req.user!.region]
          )
        : await pool.query(
            'SELECT id, user_id, status, total_cents, currency, subtotal_cents, discount_cents, assembly_started, created_at, paid_at FROM orders WHERE user_id = $1 ORDER BY id',
            [req.user!.id]
          );
    res.json(result.rows);
  })
);

app.get(
  '/api/orders/:id',
  auth,
  h(async (req, res) => {
    const result = await pool.query('SELECT * FROM orders WHERE id = $1', [Number(req.params.id)]);
    if (result.rows.length === 0) {
      res.status(404).json({ error: 'order not found' });
      return;
    }
    if (
      result.rows[0].user_id !== req.user!.id &&
      !(seesAllOrders(req.user!.role) && result.rows[0].delivery_region === req.user!.region)
    ) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    const items = await pool.query(
      `SELECT oi.product_id, p.name, oi.quantity, oi.price_cents, oi.refunded_quantity
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = $1 ORDER BY oi.id`,
      [req.params.id]
    );
    const payments = await pool.query(
      'SELECT id, method, amount_cents, currency, created_at FROM payments WHERE order_id = $1 ORDER BY id',
      [req.params.id]
    );
    res.json({ ...result.rows[0], items: items.rows, payments: payments.rows });
  })
);

// платежи по заказам своего региона видят поддержка и администратор
app.get(
  '/api/payments',
  auth,
  h(async (req, res) => {
    if (req.user!.role !== 'support' && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'support or admin required' });
      return;
    }
    const result = await pool.query(
      `SELECT p.id, p.order_id, u.email, p.method, p.amount_cents, p.currency, p.created_at
       FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
       WHERE o.delivery_region = $1 ORDER BY p.id`,
      [req.user!.region]
    );
    res.json(result.rows);
  })
);

// общий обработчик ошибок
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({ error: err.message });
});