import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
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
  const { email, password, region } = req.body ?? {}
  if (typeof region !== 'string' || !region.trim()) fail(400, 'Укажите регион')
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      email.length > 254 || typeof password !== 'string' || password.length < 8)
    fail(400, 'Укажите email и пароль длиной от 8 символов')
  const salt = randomBytes(16).toString('hex')
  const key = await hash(password, salt)
  const result = await db.query(
    `INSERT INTO users(email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email.trim().toLowerCase(), salt + ':' + key.toString('hex'), region.trim()])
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
  res.json({ token, role: user.role, region: user.region })
})

app.get('/products', async (_req, res) => {
  res.json((await db.query('SELECT * FROM products ORDER BY id')).rows)
})

app.use(async (req, res, next) => {
  const token = req.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]
  const { rows: [user] } = await db.query(
    `SELECT id, role, region FROM users JOIN sessions ON users.id = sessions.user_id
     WHERE token = $1 AND expires_at > now()`, [token])
  if (!user) fail(401, 'Требуется вход')
  res.locals.user = user
  next()
})

app.post('/products', async (req, res) => {
  if (res.locals.user.role !== 'admin') fail(403, 'Требуются права администратора')
  const { name, price, stock, currency = 'RUB' } = req.body ?? {}
  if (!['RUB', 'USD', 'EUR'].includes(currency)) fail(400, 'Допустимые валюты: RUB, USD, EUR')
  if (typeof name !== 'string' || !name.trim()) fail(400, 'Укажите название')
  const result = await db.query(
    'INSERT INTO products(name, price, stock, currency) VALUES ($1,$2,$3,$4) RETURNING *',
    [name.trim(), integer(price), integer(stock, 0), currency])
  res.status(201).json(result.rows[0])
})

app.get('/payments', async (_req, res) => {
  const { role } = res.locals.user
  if (role !== 'support' && role !== 'admin') fail(403, 'Нет доступа к платежам')
  const result = await db.query(
    `SELECT p.id AS payment_id, p.order_id, p.provider, o.currency, p.amount,
       p.refunded AS refunded_amount,
       CASE WHEN p.refunded = 0 THEN 'paid' WHEN p.refunded = p.amount THEN 'refunded'
            ELSE 'partially_refunded' END AS status
     FROM payment_balances p JOIN orders o ON o.id = p.order_id
     WHERE o.delivery_region = $1 ORDER BY p.id DESC`, [res.locals.user.region])
  res.json(result.rows.map(payment => ({
    ...payment, amount: Number(payment.amount), refunded_amount: Number(payment.refunded_amount)
  })))
})

app.get('/orders', async (_req, res) => {
  const user = res.locals.user
  if (user.role === 'support') fail(403, 'Нет доступа к заказам')
  const result = await db.query(
    `SELECT o.*, (SELECT coalesce(sum(amount), 0) FROM payments WHERE order_id = o.id) AS paid_amount,
       json_agg((to_jsonb(i) - 'order_id') || jsonb_build_object('currency', o.currency)
                ORDER BY i.product_id) AS items
     FROM orders o JOIN order_items i ON i.order_id = o.id
     WHERE o.user_id = $1 OR o.delivery_region = $2 GROUP BY o.id ORDER BY o.id DESC`,
    user.role === 'buyer' ? [user.id, null] : [null, user.region])
  res.json(result.rows.map(order => ({
    ...order, subtotal: Number(order.subtotal), discount: Number(order.discount), total: Number(order.total),
    paid_amount: Number(order.paid_amount)
  })))
})

const requireShopper: RequestHandler = (_req, res, next) => {
  const { role } = res.locals.user
  if (role !== 'buyer' && role !== 'admin') fail(403, 'Нет доступа к покупкам')
  next()
}

app.use('/cart', requireShopper)

app.get('/cart', async (_req, res) => {
  const result = await db.query(
    `SELECT product_id, name, price, currency, quantity FROM cart JOIN products ON id = product_id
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

app.post('/orders', requireShopper, async (req, res) => {
  const user = res.locals.user
  const address = req.body?.deliveryAddress
  if (typeof address?.region !== 'string' || !address.region.trim())
    fail(400, 'Укажите регион в адресе доставки')
  const region = address.region.trim()
  if (user.role === 'admin' && user.region !== region) fail(403, 'Недоступный регион доставки')
  const promoCode = req.body?.promoCode ?? null
  if (promoCode !== null && typeof promoCode !== 'string') fail(400, 'Промокод должен быть строкой')
  const order = await transaction(async client => {
    // При ошибке откат вернёт корзину и все списанные товары.
    const { rows: items } = await client.query(
      `WITH items AS (DELETE FROM cart WHERE user_id = $1 RETURNING product_id, quantity)
       SELECT * FROM items ORDER BY product_id`, [user.id])
    if (!items.length) fail(409, 'Корзина пуста')
    let subtotal = 0
    for (const item of items) {
      const { rows: [product] } = await client.query(
        `UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2
         RETURNING name, price, currency`, [item.product_id, item.quantity])
      if (!product) fail(409, 'Недостаточно товара на складе')
      Object.assign(item, product, { returned_quantity: 0 })
      if (item.currency !== items[0].currency) fail(409, 'Все товары заказа должны быть в одной валюте')
      subtotal += item.price * item.quantity
      if (!Number.isSafeInteger(subtotal)) fail(400, 'Слишком большая сумма заказа')
    }
    const currency = items[0].currency
    const volumePercent = currency === 'RUB' && subtotal > 500_000 ? 10 : 0
    const promoPercent = promoCode === 'SALE20' ? 20 : 0
    const percent = Math.min(50, Math.max(volumePercent, promoPercent))
    // Округляем скидку один раз до ближайшей копейки или цента.
    const discount = Number((BigInt(subtotal) * BigInt(percent) + 50n) / 100n)
    const { rows: [order] } = await client.query(
      `INSERT INTO orders(user_id, currency, promo_code, subtotal, discount, delivery_address)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [user.id, currency, promoCode, subtotal, discount, { ...address, region }])
    for (const item of items) {
      await client.query(
        `INSERT INTO order_items(order_id, product_id, quantity, name, price)
         VALUES ($1,$2,$3,$4,$5)`, [order.id, item.product_id, item.quantity, item.name, item.price])
    }
    return { ...order, items, subtotal, discount, total: Number(order.total), paid_amount: 0 }
  })
  res.status(201).json(order)
})

function chargeCard(token: string, amount: number, currency: string) {
  if (token !== 'card_ok' && token !== 'card_declined') fail(400, 'Неверный токен карты')
  return { approved: token === 'card_ok' && amount > 0, currency }
}

function capturePayPal(approvalId: string, amount: { currency: string, value: string }) {
  if (approvalId !== 'paypal_ok' && approvalId !== 'paypal_declined')
    fail(400, 'Неверный код подтверждения PayPal')
  return { status: approvalId === 'paypal_ok' ? 'COMPLETED' : 'DENIED', amount }
}

function decimalAmount(amount: number) {
  const digits = String(amount).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

function refundCard(paymentId: number, amount: number, currency: string, reason: string) {
  return { reference: 'card-refund-payment-' + paymentId, amount, currency, reason }
}

function refundPayPal(request: { captureId: string, amount: { currency: string, value: string }, note: string }) {
  return { id: 'paypal-refund-payment-' + request.captureId, amount: request.amount, note: request.note }
}

async function lockOrder(client: PoolClient, id: number, userId: number | null, region: string | null) {
  const { rows: [order] } = await client.query(
    'SELECT * FROM orders WHERE id = $1 AND (user_id = $2 OR delivery_region = $3) FOR UPDATE',
    [id, userId, region])
  if (!order) fail(404, 'Заказ не найден')
  return order
}

const minimumPayment: Record<string, number> = { RUB: 10_000, USD: 200, EUR: 200 }

app.post('/orders/:id/pay', requireShopper, async (req, res) => {
  const id = integer(Number(req.params.id))
  const { method = 'card', cardToken, approvalId } = req.body ?? {}
  const payment = await transaction(async client => {
    const user = res.locals.user
    const order = await lockOrder(client, id, user.id, null)
    if (user.role === 'admin' && order.delivery_region !== user.region) fail(404, 'Заказ не найден')
    const total = Number(order.total)
    if (order.status !== 'pending') fail(409, 'Заказ не ожидает оплаты')
    const minimum = minimumPayment[order.currency]
    if (total < minimum) fail(409, `Минимальная сумма оплаты — ${decimalAmount(minimum)} ${order.currency}`)
    // Читаем платежи после блокировки заказа, чтобы учесть параллельную оплату.
    const { rows: [balance] } = await client.query(
      'SELECT coalesce(sum(amount), 0) AS paid FROM payments WHERE order_id = $1', [id])
    const paid = Number(balance.paid)
    const remaining = total - paid
    const { amount = remaining } = req.body ?? {}
    if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, 'Укажите положительную целую сумму платежа')
    if (amount > remaining) fail(409, 'Сумма платежа превышает остаток по заказу')
    let currency: string
    if (method === 'card') {
      const result = chargeCard(cardToken, amount, order.currency)
      if (!result.approved) fail(402, 'Банк отклонил платёж')
      currency = result.currency
    } else if (method === 'paypal') {
      const result = capturePayPal(approvalId, { currency: order.currency, value: decimalAmount(amount) })
      if (result.status !== 'COMPLETED') fail(402, 'PayPal отклонил платёж')
      currency = result.amount.currency
    } else {
      fail(400, 'Неизвестный способ оплаты')
    }
    const { rows: [record] } = await client.query(
      'INSERT INTO payments(order_id, provider, amount) VALUES ($1,$2,$3) RETURNING id', [id, method, amount])
    const status = amount === remaining ? 'paid' : 'pending'
    const singleMethod = paid === 0 || order.payment_method === method ? method : null
    await client.query('UPDATE orders SET status = $2, payment_method = $3 WHERE id = $1',
      [id, status, singleMethod])
    return { payment_id: record.id, status, amount, currency, paid_amount: paid + amount, remaining: remaining - amount }
  })
  res.json({ id, ...payment })
})

app.post('/orders/:id/start-assembly', async (req, res) => {
  if (res.locals.user.role !== 'admin') fail(403, 'Требуются права администратора')
  const id = integer(Number(req.params.id))
  const result = await db.query(
    `UPDATE orders SET assembly_started = true
     WHERE id = $1 AND delivery_region = $2 AND status IN ('pending', 'paid') AND NOT assembly_started`,
    [id, res.locals.user.region])
  if (!result.rowCount) fail(409, 'Нельзя начать сборку этого заказа')
  res.json({ id, assembly_started: true })
})

app.post('/orders/:id/deliver', async (req, res) => {
  if (res.locals.user.role !== 'admin') fail(403, 'Требуются права администратора')
  const id = integer(Number(req.params.id))
  const result = await db.query(
    "UPDATE orders SET status = 'delivered' WHERE id = $1 AND delivery_region = $2 AND status = 'paid'",
    [id, res.locals.user.region])
  if (!result.rowCount) fail(409, 'Для доставки нужен оплаченный заказ')
  res.json({ id, status: 'delivered' })
})

// Заказ уже заблокирован. При отмене возвращаем весь доступный остаток.
async function refundPayments(client: PoolClient, id: number, currency: string, reason: string, requested?: number) {
  const { rows: payments } = await client.query(
    'SELECT * FROM payment_balances WHERE order_id = $1 ORDER BY id', [id])
  const available = payments.reduce((sum, p) => sum + (Number(p.amount) - Number(p.refunded)), 0)
  let remaining = requested ?? available
  if (remaining > available || (requested !== undefined && !payments.length))
    fail(409, 'Сумма возврата превышает доступную сумму платежей')

  const results = []
  for (const payment of payments) {
    if (!remaining) break
    const refunded = Number(payment.refunded)
    const amount = Math.min(remaining, Number(payment.amount) - refunded)
    if (!amount) continue
    const provider = payment.provider
    let reference: string
    if (provider === 'card') {
      reference = refundCard(payment.id, amount, currency, reason).reference
    } else {
      reference = refundPayPal({
        captureId: String(payment.id), amount: { currency, value: decimalAmount(amount) }, note: reason
      }).id
    }
    if (refunded) reference += '-' + refunded
    await client.query(
      `INSERT INTO refunds(order_id, payment_id, provider, provider_ref, amount, currency, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, payment.id, provider, reference, amount, currency, reason])
    results.push({ payment_id: payment.id, provider, amount, currency, reason })
    remaining -= amount
  }
  return results
}

app.post(['/orders/:id/cancel', '/orders/:id/refunds'], async (req, res) => {
  const id = integer(Number(req.params.id))
  const user = res.locals.user
  const cancel = /\/cancel\/?$/i.test(req.path)
  if (user.role === 'support' || (!cancel && user.role === 'buyer')) fail(403, 'Нет права на операцию')

  const result = await transaction(async client => {
    const order = user.role === 'buyer'
      ? await lockOrder(client, id, user.id, null)
      : await lockOrder(client, id, null, user.region)
    if (order.status === 'cancelled') fail(409, 'Заказ уже отменён')
    if (cancel && order.status === 'delivered') fail(409, 'Доставленный заказ нельзя отменить')
    if (cancel && order.assembly_started) fail(409, 'После начала сборки заказ нельзя отменить')
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (cancel && !reason) fail(400, 'Укажите причину отмены')

    const { rows: items } = await client.query(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_id', [id])
    const quantities = new Map<number, number>()
    let requested: number | undefined
    if (!cancel) {
      const lines = req.body?.items
      if (!Array.isArray(lines) || !lines.length) fail(400, 'Укажите возвращаемые товары')
      for (const line of lines) {
        const product = integer(line?.product_id)
        if (quantities.has(product)) fail(400, 'Товар указан дважды')
        quantities.set(product, integer(line?.quantity))
      }
      let before = 0
      let added = 0
      let matched = 0
      for (const item of items) {
        before += item.price * item.returned_quantity
        const quantity = quantities.get(item.product_id)
        if (!quantity) continue
        if (quantity > item.quantity - item.returned_quantity) fail(409, 'Превышено количество товара для возврата')
        added += item.price * quantity
        matched++
      }
      if (matched !== quantities.size) fail(400, 'Товар отсутствует в заказе')
      // Округляем накопленную долю скидки, чтобы последняя позиция закрыла сумму точно.
      const subtotal = BigInt(order.subtotal)
      const net = (gross: number) => gross - Number(
        (BigInt(gross) * BigInt(order.discount) + subtotal / 2n) / subtotal)
      requested = net(before + added) - net(before)
    }

    const refunds = await refundPayments(client, id, order.currency, reason || 'Возврат товаров', requested)
    for (const item of items) {
      const quantity = cancel ? item.quantity - item.returned_quantity : quantities.get(item.product_id)
      if (!quantity) continue
      await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [item.product_id, quantity])
      await client.query(
        'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [id, item.product_id, quantity])
    }
    if (cancel) await client.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [id])
    let message = cancel ? `Заказ №${id} отменён.` : `Оформлен возврат товаров по заказу №${id}.`
    if (reason) message += ` Причина: ${reason}`
    for (const { amount, currency, provider } of refunds) {
      message += `\nВозврат ${decimalAmount(amount)} ${currency} оформлен через ${provider === 'card' ? 'карточный шлюз' : 'PayPal'}.`
    }
    await client.query('INSERT INTO notifications(order_id, user_id, message) VALUES ($1,$2,$3)',
      [id, order.user_id, message])
    if (!cancel) return { id, status: order.status, amount: requested, currency: order.currency, refunds }
    const refund = refunds.length === 1 ? { provider: refunds[0].provider, amount: refunds[0].amount,
      currency: refunds[0].currency, reason } : null
    return { id, status: 'cancelled', refunds, refund }
  })
  res.json(result)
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
