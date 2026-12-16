import express, { ErrorRequestHandler } from 'express';
import { Pool, PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const app = express();
export const db = new Pool({ connectionString: process.env.DATABASE_URL });
export async function initialize() {
  await db.query(await readFile(path.join(__dirname, '../schema.sql'), 'utf8'));
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
function integer(value: unknown, min: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > 2147483647)
    throw new HttpError(400, 'Ожидалось целое число в допустимом диапазоне');
  return value;
}
async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}
function regionName(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'Укажите регион');
  return value.trim();
}
type Money = { amount: number, currency: string };
function chargeCard(token: unknown, money: Money) {
  if (token === 'test_declined') throw new HttpError(402, 'Банк отклонил платёж');
  if (token !== 'test_approved') throw new HttpError(400, 'Требуется тестовый токен карты');
  return money;
}

function capturePayPalOrder({ approvalId, money }: { approvalId: unknown, money: Money }) {
  switch (approvalId) {
    case 'paypal_approved': return { status: 'COMPLETED', captured: money };
    case 'paypal_declined': throw new HttpError(402, 'PayPal отклонил платёж');
    default: throw new HttpError(400, 'Требуется тестовый идентификатор подтверждения PayPal');
  }
}
app.use(express.json());
app.post('/auth/register', async (req, res) => {
  const { email, password } = req.body ?? {};
  const region = regionName(req.body?.region);
  if (typeof email !== 'string' || email.length > 254 || !/^\S+@\S+\.\S+$/.test(email.trim()) ||
      typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72)
    throw new HttpError(400, 'Проверьте email и пароль (от 8 символов до 72 байт)');
  const result = await db.query(
    'INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,email,role,region',
    [email.trim().toLowerCase(), await bcrypt.hash(password, 10), region]);
  if (!result.rowCount) throw new HttpError(409, 'Email уже зарегистрирован');
  res.status(201).json(result.rows[0]);
});
app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string' || Buffer.byteLength(password) > 72)
    throw new HttpError(400, 'Проверьте email и пароль');
  const { rows: [user] } = await db.query('SELECT * FROM users WHERE email=$1', [email.trim().toLowerCase()]);
  if (!user || !await bcrypt.compare(password, user.password_hash)) throw new HttpError(401, 'Неверный email или пароль');
  const token = randomBytes(32).toString('hex');
  await db.query('INSERT INTO sessions(token_hash,user_id) VALUES ($1,$2)', [digest(token), user.id]);
  res.json({ token });
});
app.get('/products', async (_req, res) => {
  res.json((await db.query('SELECT * FROM products ORDER BY id')).rows);
});
app.use(async (req, res, next) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') ?? '')?.[1];
  if (!token) throw new HttpError(401, 'Требуется вход');
  const { rows: [user] } = await db.query(
    'SELECT u.id,u.role,u.region FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now()',
    [digest(token)]);
  if (!user) throw new HttpError(401, 'Недействительный токен');
  res.locals.user = user;
  next();
});
app.post('/products', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const { name, price, stock, currency = 'RUB' } = req.body ?? {};
  if (!['RUB','USD','EUR'].includes(currency)) throw new HttpError(400, 'Допустимые валюты: RUB, USD, EUR');
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Требуется название');
  const result = await db.query('INSERT INTO products(name,price,stock,currency) VALUES ($1,$2,$3,$4) RETURNING *',
    [name.trim(), integer(price, 0), integer(stock, 0), currency]);
  res.status(201).json(result.rows[0]);
});
app.get('/cart', async (_req, res) => {
  const result = await db.query('SELECT p.*,c.quantity FROM cart c JOIN products p ON p.id=c.product_id WHERE user_id=$1 ORDER BY p.id',
    [res.locals.user.id]);
  res.json(result.rows);
});
app.put('/cart/:id', async (req, res) => {
  const id = integer(Number(req.params.id), 1);
  const quantity = integer(req.body?.quantity, 0);
  const user = res.locals.user.id;
  await transaction(async client => {
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
    if (quantity === 0) {
      await client.query('DELETE FROM cart WHERE user_id=$1 AND product_id=$2', [user, id]);
      return;
    }
    if (!(await client.query('SELECT id FROM products WHERE id=$1', [id])).rowCount)
      throw new HttpError(404, 'Товар не найден');
    await client.query(`INSERT INTO cart VALUES ($1,$2,$3) ON CONFLICT(user_id,product_id)
      DO UPDATE SET quantity=excluded.quantity`, [user, id, quantity]);
  });
  res.sendStatus(204);
});
app.post('/orders', async (req, res) => {
  const user = res.locals.user.id;
  const address = req.body?.deliveryAddress;
  const deliveryAddress = { ...address, region: regionName(address?.region) };
  const promoCode = req.body?.promoCode === 'SALE20' ? 'SALE20' : null;
  const order = await transaction(async client => {
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user]);
    const { rows: items } = await client.query(`SELECT p.*,c.quantity FROM cart c JOIN products p ON p.id=c.product_id
      WHERE user_id=$1 ORDER BY p.id FOR UPDATE OF p`, [user]);
    if (!items.length) throw new HttpError(409, 'Корзина пуста');
    const currency = items[0].currency;
    if (items.some(item => item.currency !== currency)) throw new HttpError(409, 'В заказе должны быть товары в одной валюте');
    if (items.some(item => item.quantity > item.stock)) throw new HttpError(409, 'Недостаточно товара на складе');
    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    if (!Number.isSafeInteger(subtotal)) throw new HttpError(400, 'Слишком большая сумма заказа');
    const threshold = currency === 'RUB' ? 500_000 : 10_000;
    const percent = Math.max(subtotal > threshold ? 10 : 0, promoCode ? 20 : 0);
    const roundedDiscount = Number((BigInt(subtotal) * BigInt(percent) + 50n) / 100n);
    const discount = Math.min(roundedDiscount, Math.floor(subtotal / 2));
    const total = subtotal - discount;
    const { rows: [order] } = await client.query(
      'INSERT INTO orders(user_id,currency,promo_code,total,delivery_address) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [user,currency,promoCode,total,JSON.stringify(deliveryAddress)]);
    for (const item of items) {
      await client.query('UPDATE products SET stock=stock-$2 WHERE id=$1', [item.id, item.quantity]);
      await client.query('INSERT INTO order_items VALUES ($1,$2,$3,$4,$5)', [order.id,item.id,item.name,item.price,item.quantity]);
    }
    await client.query('DELETE FROM cart WHERE user_id=$1', [user]);
    return { ...order, subtotal, discount, total, paid_amount: 0, items: items.map(i => ({ product_id: i.id, name: i.name, price: i.price, quantity: i.quantity, returned_quantity: 0 })) };
  });
  res.status(201).json(order);
});
app.get('/orders', async (_req, res) => {
  const user = res.locals.user;
  const regional = ['admin','manager'].includes(user.role);
  const result = await db.query(`SELECT o.*,o.total::float8 AS total,sum(i.price::bigint*i.quantity)::float8 AS subtotal,
    (sum(i.price::bigint*i.quantity)-o.total)::float8 AS discount,
    (SELECT coalesce(sum(amount),0)::float8 FROM payments WHERE order_id=o.id) AS paid_amount,
    json_agg(json_build_object('product_id',i.product_id,'name',i.name,'price',i.price,'quantity',i.quantity,'returned_quantity',i.returned_quantity)
      ORDER BY i.product_id) AS items FROM orders o JOIN order_items i ON i.order_id=o.id
    WHERE o.user_id=$1 OR lower(o.delivery_region)=lower($2) GROUP BY o.id ORDER BY o.id DESC`,
    [regional ? null : user.id, regional ? user.region : null]);
  res.json(result.rows);
});
app.get('/payments', async (_req, res) => {
  if (!['support','admin'].includes(res.locals.user.role)) throw new HttpError(403, 'Нет доступа к платежам');
  const result = await db.query(`SELECT p.id AS payment_id,p.order_id,p.method AS payment_method,o.currency,
    p.amount::float8, sum(r.amount)::bigint=p.amount AND count(r.payment_id)>0 AS refunded,
    coalesce(sum(r.amount),0)::float8 AS refunded_amount
    FROM payments p JOIN orders o ON o.id=p.order_id
    LEFT JOIN refunds r ON r.payment_id=p.id WHERE lower(o.delivery_region)=lower($1)
    GROUP BY p.id,o.currency ORDER BY p.id DESC`, [res.locals.user.region]);
  res.json(result.rows);
});
async function lockOrder(client: PoolClient, id: number, userId: number | null, region: string | null = null) {
  const { rows: [order] } = await client.query(
    `SELECT status,payment_method,currency,assembly_started,total::float8 FROM orders
     WHERE id=$1 AND (user_id=$2 OR lower(delivery_region)=lower($3)) FOR UPDATE`, [id,userId,region]);
  if (!order) throw new HttpError(404, 'Заказ не найден');
  return order;
}

app.post('/orders/:id/pay', async (req, res) => {
  const id = integer(Number(req.params.id), 1);
  const payment = await transaction(async client => {
    const order = await lockOrder(client, id, res.locals.user.id);
    if (order.status !== 'pending') throw new HttpError(409, 'Оплата недоступна для этого заказа');
    const { method = 'card', cardToken, approvalId } = req.body ?? {};
    const minimum = order.currency === 'RUB' ? 10_000 : 200;
    if (order.total < minimum)
      throw new HttpError(422, `Минимальная сумма для оплаты — ${minimum / 100} ${order.currency}`);
    const { rows: [balance] } = await client.query(
      'SELECT coalesce(sum(amount),0)::float8 AS paid FROM payments WHERE order_id=$1', [id]);
    const remaining = order.total - balance.paid;
    const { amount = remaining } = req.body ?? {};
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpError(400, 'Сумма платежа должна быть положительным целым числом');
    if (amount > remaining) throw new HttpError(409, 'Сумма платежа превышает остаток заказа');
    const money = { amount, currency: order.currency };
    let captured: Money;
    switch (method) {
      case 'card':
        captured = chargeCard(cardToken, money);
        break;
      case 'paypal':
        captured = capturePayPalOrder({ approvalId, money }).captured;
        break;
      default: throw new HttpError(400, 'Выберите card или paypal');
    }
    const { rows: [entry] } = await client.query(
      'INSERT INTO payments(order_id,method,amount) VALUES ($1,$2,$3) RETURNING id', [id,method,captured.amount]);
    const status = amount === remaining ? 'paid' : 'pending';
    await client.query('UPDATE orders SET status=$2,payment_method=$3 WHERE id=$1', [id,status,method]);
    return { ...captured, payment_id: entry.id, status, remaining: remaining - amount };
  });
  res.json({ id, ...payment });
});

function refundCard(paymentId: number, money: Money, reason: string, suffix: string) {
  return { provider: 'card', ...money, reason, reference: 'card-refund-payment-' + paymentId + suffix };
}
function refundPayPal({ paymentId, money, reason, suffix }: { paymentId: number, money: Money, reason: string, suffix: string }) {
  return { id: 'paypal-refund-payment-' + paymentId + suffix, refunded: money, reason };
}

// Вызывается под блокировкой заказа. При отмене возвращаем весь доступный остаток.
async function refundPayments(client: PoolClient, id: number, currency: string, reason: string, itemReturn?: { id: string, amount: number }) {
  const { rows: payments } = await client.query(`SELECT p.id,p.method,
    (p.amount-coalesce(sum(r.amount),0))::float8 AS available FROM payments p
    LEFT JOIN refunds r ON r.payment_id=p.id WHERE p.order_id=$1 GROUP BY p.id ORDER BY p.id`, [id]);
  const available = payments.reduce((sum, p) => sum + p.available, 0);
  let remaining = itemReturn?.amount ?? available;
  if (remaining > available) throw new HttpError(409, 'Сумма возврата превышает остаток платежей');
  const suffix = itemReturn ? '-' + itemReturn.id : '';
  const receipts = [];
  for (const payment of payments) {
    const amount = Math.min(remaining, payment.available);
    if (!amount) continue;
    const money = { amount, currency };
    let receipt;
    if (payment.method === 'card') {
      receipt = refundCard(payment.id, money, reason, suffix);
    } else {
      const result = refundPayPal({ paymentId: payment.id, money, reason, suffix });
      receipt = { provider: 'paypal', ...result.refunded, reason: result.reason, reference: result.id };
    }
    await client.query('INSERT INTO refunds(order_id,provider,amount,reference,currency,reason,payment_id,return_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, receipt.provider, receipt.amount, receipt.reference, receipt.currency, receipt.reason, payment.id,itemReturn?.id]);
    receipts.push({ ...receipt, payment_id: payment.id });
    remaining -= amount;
  }
  return receipts;
}

app.post('/orders/:id/refunds', async (req, res) => {
  const user = res.locals.user;
  if (!['manager','admin'].includes(user.role)) throw new HttpError(403, 'Требуются права менеджера или администратора');
  const id = integer(Number(req.params.id), 1);
  const result = await transaction(async client => {
    const order = await lockOrder(client, id, null, user.region);
    if (order.status === 'cancelled') throw new HttpError(409, 'Заказ отменён');
    const { items, reason = 'Возврат позиций заказа' } = req.body ?? {};
    if (!Array.isArray(items) || !items.length || typeof reason !== 'string' || !reason.trim())
      throw new HttpError(400, 'Проверьте позиции и причину возврата');
    const quantities = new Map<number, number>();
    for (const item of items) {
      const productId = integer(item?.product_id, 1);
      if (quantities.has(productId)) throw new HttpError(400, 'Позиция указана дважды');
      quantities.set(productId, integer(item.quantity, 1));
    }
    const { rows: lines } = await client.query(
      'SELECT product_id,price,quantity,returned_quantity FROM order_items WHERE order_id=$1 ORDER BY product_id', [id]);
    let subtotal = 0n, previouslyReturned = 0n, selected = 0n;
    const returnedItems = [];
    for (const line of lines) {
      const price = BigInt(line.price);
      subtotal += price * BigInt(line.quantity);
      previouslyReturned += price * BigInt(line.returned_quantity);
      const quantity = quantities.get(line.product_id) ?? 0;
      if (!quantity) continue;
      if (quantity > line.quantity - line.returned_quantity) throw new HttpError(409, 'Превышено доступное количество товара');
      selected += price * BigInt(quantity);
      returnedItems.push({ product_id: line.product_id, quantity });
    }
    if (returnedItems.length !== quantities.size)
      throw new HttpError(400, 'Позиция отсутствует в заказе');
    // Округляем накопленную сумму: при возврате последней позиции не теряется копейка.
    const net = (gross: bigint) => subtotal === 0n ? 0n : (gross * BigInt(order.total) + subtotal / 2n) / subtotal;
    const amount = Number(net(previouslyReturned + selected) - net(previouslyReturned));
    const returnId = randomUUID();
    await client.query('INSERT INTO item_returns(id,order_id,items,amount,reason) VALUES ($1,$2,$3,$4,$5)',
      [returnId,id,JSON.stringify(returnedItems),amount,reason.trim()]);
    const refunds = await refundPayments(client, id, order.currency, reason.trim(), { id: returnId, amount });
    for (const item of returnedItems) {
      await client.query('UPDATE order_items SET returned_quantity=returned_quantity+$3 WHERE order_id=$1 AND product_id=$2', [id,item.product_id,item.quantity]);
      await client.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [item.product_id,item.quantity]);
    }
    return { return_id: returnId, order_id: id, amount, currency: order.currency, items: returnedItems, refunds };
  });
  res.status(201).json(result);
});

app.post('/orders/:id/cancel', async (req, res) => {
  const user = res.locals.user;
  if (user.role === 'support') throw new HttpError(403, 'Поддержке недоступна отмена заказов');
  const id = integer(Number(req.params.id), 1);
  const refunds = await transaction(async client => {
    const regional = ['admin','manager'].includes(user.role);
    const order = await lockOrder(client, id, regional ? null : user.id, regional ? user.region : null);
    if (order.status !== 'pending' && order.status !== 'paid')
      throw new HttpError(409, 'Доставленный или отменённый заказ нельзя отменить');
    if (order.assembly_started) throw new HttpError(409, 'Сборка заказа уже началась');
    if (typeof req.body?.reason !== 'string' || !req.body.reason.trim())
      throw new HttpError(400, 'Укажите причину отмены');
    const reason = req.body.reason.trim();
    const { rows: items } = await client.query(
      'SELECT product_id,quantity-returned_quantity AS quantity FROM order_items WHERE order_id=$1 ORDER BY product_id', [id]);
    const receipts = await refundPayments(client, id, order.currency, reason);
    let message = `Заказ №${id} отменён.`;
    if (receipts.length) {
      const amount = receipts.reduce((sum, receipt) => sum + receipt.amount, 0);
      const unit = order.currency === 'RUB' ? 'коп.' : `центов (${order.currency}).`;
      message += ` Возвращено ${amount} ${unit}`;
    }
    for (const item of items)
      await client.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [item.product_id, item.quantity]);
    await client.query("UPDATE orders SET status='cancelled' WHERE id=$1", [id]);
    await client.query('UPDATE order_items SET returned_quantity=quantity WHERE order_id=$1', [id]);
    await client.query('INSERT INTO notifications(order_id,message) VALUES ($1,$2)', [id, message + ' Причина: ' + reason]);
    return receipts;
  });
  res.json({ id, status: 'cancelled', refunds, refund: refunds.length === 1 ? refunds[0] : null });
});
app.get('/notifications', async (_req, res) => {
  const result = await db.query(`SELECT n.order_id,n.message FROM notifications n JOIN orders o ON o.id=n.order_id
    WHERE o.user_id=$1 ORDER BY n.order_id DESC`, [res.locals.user.id]);
  res.json(result.rows);
});
app.post('/orders/:id/start-assembly', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const id = integer(Number(req.params.id), 1);
  const result = await db.query(`UPDATE orders SET assembly_started=true WHERE id=$1 AND status IN ('pending','paid')
    AND lower(delivery_region)=lower($2) RETURNING id,status,assembly_started`, [id,res.locals.user.region]);
  if (!result.rowCount) throw new HttpError(409, 'Начать сборку этого заказа нельзя');
  res.json(result.rows[0]);
});
app.post('/orders/:id/deliver', async (req, res) => {
  if (res.locals.user.role !== 'admin') throw new HttpError(403, 'Требуются права администратора');
  const id = integer(Number(req.params.id), 1);
  const result = await db.query(`UPDATE orders SET status='delivered', assembly_started=true
    WHERE id=$1 AND status='paid' AND lower(delivery_region)=lower($2) RETURNING id,status`, [id,res.locals.user.region]);
  if (!result.rowCount) throw new HttpError(409, 'Для доставки требуется оплаченный заказ');
  res.json(result.rows[0]);
});
const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  const status = error instanceof HttpError ? error.status : error.status === 400 ? 400 : 500;
  if (status === 500) console.error(error);
  res.status(status).json({ error: status === 500 ? 'Ошибка сервера' : error.message });
};
app.use(handleError);
if (require.main === module) {
  initialize().then(() => app.listen(Number(process.env.PORT ?? 3000)))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
