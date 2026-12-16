import express, { type ErrorRequestHandler } from 'express'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { Pool, type PoolClient } from 'pg'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
export const db = new Pool({ connectionString: process.env.DATABASE_URL })
await db.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'))

export const app = express()
app.use(express.json())

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status })
}

function integer(value: unknown, min = 1): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > 2147483647)
    fail(400, 'Недопустимое целое число')
  return value
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

const deriveKey = promisify(scrypt)
async function hash(password: string, salt: string) {
  return await deriveKey(password, salt, 64) as Buffer
}

app.post('/register', async (req, res) => {
  const { email, password } = req.body ?? {}
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      email.length > 254 || typeof password !== 'string' || password.length < 8)
    fail(400, 'Укажите email и пароль длиной от 8 символов')
  const salt = randomBytes(16).toString('hex')
  const key = await hash(password, salt)
  const result = await db.query(
    `INSERT INTO users(email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role`,
    [email.trim().toLowerCase(), salt + ':' + key.toString('hex')])
  if (!result.rowCount) fail(409, 'Email уже зарегистрирован')
  res.status(201).json(result.rows[0])
})

app.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {}
  if (typeof email !== 'string' || typeof password !== 'string') fail(400, 'Нужны email и пароль')
  const { rows: [user] } = await db.query('SELECT * FROM users WHERE email = $1', [email.trim().toLowerCase()])
  const [salt, key] = user?.password_hash.split(':') ?? ['', '']
  const attempt = await hash(password, salt)
  if (!user || !timingSafeEqual(attempt, Buffer.from(key, 'hex'))) fail(401, 'Неверный email или пароль')
  const token = randomBytes(32).toString('hex')
  await db.query('INSERT INTO sessions(token, user_id) VALUES ($1, $2)', [token, user.id])
  res.json({ token, role: user.role })
})

app.get('/products', async (_req, res) => {
  res.json((await db.query('SELECT * FROM products ORDER BY id')).rows)
})

app.use(async (req, res, next) => {
  const token = req.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]
  const { rows: [user] } = await db.query(
    `SELECT id, role FROM users JOIN sessions ON users.id = sessions.user_id
     WHERE token = $1 AND expires_at > now()`, [token])
  if (!user) fail(401, 'Требуется вход')
  res.locals.user = user
  next()
})

app.post('/products', async (req, res) => {
  if (res.locals.user.role !== 'admin') fail(403, 'Требуются права администратора')
  const { name, price, stock } = req.body ?? {}
  if (typeof name !== 'string' || !name.trim()) fail(400, 'Укажите название')
  const result = await db.query(
    'INSERT INTO products(name, price, stock) VALUES ($1,$2,$3) RETURNING *',
    [name.trim(), integer(price), integer(stock, 0)])
  res.status(201).json(result.rows[0])
})

app.get('/cart', async (_req, res) => {
  const result = await db.query(
    `SELECT product_id, name, price, quantity FROM cart JOIN products ON id = product_id
     WHERE user_id = $1 ORDER BY product_id`, [res.locals.user.id])
  res.json(result.rows)
})

app.put('/cart/:id', async (req, res) => {
  const product = integer(Number(req.params.id))
  const quantity = integer(req.body?.quantity, 0)
  const user = res.locals.user.id
  if (quantity === 0) {
    await db.query('DELETE FROM cart WHERE user_id = $1 AND product_id = $2', [user, product])
  } else {
    const result = await db.query(
      `INSERT INTO cart(user_id, product_id, quantity)
       SELECT $1, id, $3 FROM products WHERE id = $2
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = excluded.quantity`,
      [user, product, quantity])
    if (!result.rowCount) fail(404, 'Товар не найден')
  }
  res.sendStatus(204)
})

app.post('/orders', async (_req, res) => {
  const user = res.locals.user.id
  const order = await transaction(async client => {
    // При ошибке откат вернёт корзину и все списанные товары.
    const { rows: items } = await client.query(
      `WITH items AS (DELETE FROM cart WHERE user_id = $1 RETURNING product_id, quantity)
       SELECT * FROM items ORDER BY product_id`, [user])
    if (!items.length) fail(409, 'Корзина пуста')
    const { rows: [order] } = await client.query(
      'INSERT INTO orders(user_id) VALUES ($1) RETURNING *', [user])
    let total = 0
    for (const item of items) {
      const { rows: [product] } = await client.query(
        `UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2
         RETURNING name, price`, [item.product_id, item.quantity])
      if (!product) fail(409, 'Недостаточно товара на складе')
      Object.assign(item, product)
      total += item.price * item.quantity
      if (!Number.isSafeInteger(total)) fail(400, 'Слишком большая сумма заказа')
      await client.query(
        `INSERT INTO order_items(order_id, product_id, quantity, name, price)
         VALUES ($1,$2,$3,$4,$5)`, [order.id, item.product_id, item.quantity, item.name, item.price])
    }
    return { ...order, items, total }
  })
  res.status(201).json(order)
})

app.get('/orders', async (_req, res) => {
  const user = res.locals.user
  const result = await db.query(
    `SELECT o.*, sum(i.price::bigint * i.quantity)::bigint AS total,
       json_agg(to_jsonb(i) - 'order_id' ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = $1 OR $2::boolean GROUP BY o.id ORDER BY o.id DESC`,
    [user.id, user.role === 'admin'])
  res.json(result.rows.map(order => ({ ...order, total: Number(order.total) })))
})

function chargeCard(token: string, kopecks: number) {
  if (token !== 'card_ok' && token !== 'card_declined') fail(400, 'Неверный токен карты')
  return token === 'card_ok' && kopecks > 0
}

function capturePayPal(approvalId: string, amount: { currency: string, value: string }) {
  if (approvalId !== 'paypal_ok' && approvalId !== 'paypal_declined')
    fail(400, 'Неверный код подтверждения PayPal')
  return { status: approvalId === 'paypal_ok' ? 'COMPLETED' : 'DENIED', amount }
}

function paypalAmount(kopecks: number) {
  const digits = String(kopecks).padStart(3, '0')
  return { currency: 'RUB', value: digits.slice(0, -2) + '.' + digits.slice(-2) }
}

// В заглушках номер заказа служит идентификатором исходного платежа.
function refundCard(orderId: number, kopecks: number) {
  return { reference: 'card-refund-' + orderId, kopecks }
}

function refundPayPal(request: { captureId: string, amount: ReturnType<typeof paypalAmount> }) {
  return { id: 'paypal-refund-' + request.captureId, amount: request.amount }
}

async function buyerOrder(client: PoolClient, id: number, userId: number) {
  const { rows: [order] } = await client.query(
    'SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, userId])
  if (!order) fail(404, 'Заказ не найден')
  const { rows: items } = await client.query(
    'SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id', [id])
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  return { order, items, total }
}

app.post('/orders/:id/pay', async (req, res) => {
  const id = integer(Number(req.params.id))
  const { method = 'card', cardToken, approvalId } = req.body ?? {}
  await transaction(async client => {
    const { order, total } = await buyerOrder(client, id, res.locals.user.id)
    if (order.status !== 'pending') fail(409, 'Заказ не ожидает оплаты')
    if (method === 'card') {
      if (!chargeCard(cardToken, total)) fail(402, 'Банк отклонил платёж')
    } else if (method === 'paypal') {
      const result = capturePayPal(approvalId, paypalAmount(total))
      if (result.status !== 'COMPLETED') fail(402, 'PayPal отклонил платёж')
    } else {
      fail(400, 'Неизвестный способ оплаты')
    }
    await client.query("UPDATE orders SET status = 'paid', payment_method = $2 WHERE id = $1", [id, method])
  })
  res.json({ id, status: 'paid' })
})

app.post('/orders/:id/deliver', async (req, res) => {
  if (res.locals.user.role !== 'admin') fail(403, 'Требуются права администратора')
  const id = integer(Number(req.params.id))
  const result = await db.query("UPDATE orders SET status = 'delivered' WHERE id = $1 AND status = 'paid'", [id])
  if (!result.rowCount) fail(409, 'Для доставки нужен оплаченный заказ')
  res.json({ id, status: 'delivered' })
})

app.post('/orders/:id/cancel', async (req, res) => {
  const id = integer(Number(req.params.id))
  const refund = await transaction(async client => {
    const { order, items, total } = await buyerOrder(client, id, res.locals.user.id)
    if (order.status === 'delivered') fail(409, 'Доставленный заказ нельзя отменить')
    if (order.status === 'cancelled') fail(409, 'Заказ уже отменён')

    let refund = null
    let message = `Заказ №${id} отменён.`
    if (order.status === 'paid') {
      const provider = order.payment_method
      let reference: string
      if (provider === 'card') {
        reference = refundCard(id, total).reference
      } else if (provider === 'paypal') {
        reference = refundPayPal({ captureId: String(id), amount: paypalAmount(total) }).id
      } else {
        throw new Error('Неизвестный провайдер платежа')
      }
      await client.query(
        'INSERT INTO refunds(order_id, provider, provider_ref, amount) VALUES ($1,$2,$3,$4)',
        [id, provider, reference, total])
      refund = { provider, amount: total }
      message += ` Возврат ${total} коп. оформлен через ${provider === 'card' ? 'карточный шлюз' : 'PayPal'}.`
    }
    for (const item of items) {
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1',
        [item.product_id, item.quantity])
    }
    await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [id])
    // Заглушка отправки сохраняет уведомление в почтовом ящике покупателя.
    await client.query('INSERT INTO notifications(order_id, user_id, message) VALUES ($1,$2,$3)',
      [id, order.user_id, message])
    return refund
  })
  res.json({ id, status: 'cancelled', refund })
})

app.get('/notifications', async (_req, res) => {
  const result = await db.query(
    'SELECT order_id, message, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC',
    [res.locals.user.id])
  res.json(result.rows)
})

const onError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: error.type ? 'Ошибка запроса' : error.message })
  } else {
    console.error(error)
    res.status(500).json({ error: 'Внутренняя ошибка' })
  }
}
app.use(onError)
