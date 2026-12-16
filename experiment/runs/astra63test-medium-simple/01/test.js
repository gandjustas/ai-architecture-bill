import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Client } from 'pg'

const schema = 'shop_test_' + process.pid
const sql = new Client({ connectionString: process.env.DATABASE_URL })
const port = Number(process.env.PORT)
let db, server, admin, created

async function request(method, path, token, body, expected = 200) {
  const response = await fetch('http://127.0.0.1:' + port + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body)
  })
  const data = response.status === 204 ? null : await response.json()
  if (expected === null) return response.status
  assert.equal(response.status, expected, method + ' ' + path + ' ' + JSON.stringify(data))
  return data
}

async function buyer(name) {
  const credentials = { email: name + '@test.ru', password: 'password' }
  const user = await request('POST', '/register', null, { ...credentials, role: 'admin' }, 201)
  assert.equal(user.role, 'buyer')
  return (await request('POST', '/login', null, credentials)).token
}

before(async () => {
  await sql.connect()
  await sql.query('CREATE SCHEMA ' + schema)
  created = true
  const url = new URL(process.env.DATABASE_URL)
  url.searchParams.set('options', '-c search_path=' + schema)
  process.env.DATABASE_URL = url.href
  const service = await import('./src/app.ts')
  db = service.db
  server = service.app.listen(port, '127.0.0.1')
  await once(server, 'listening')
  admin = await buyer('admin')
  await db.query("UPDATE users SET role = 'admin' WHERE email = 'admin@test.ru'")
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  await db?.end()
  if (created) await sql.query('DROP SCHEMA ' + schema + ' CASCADE')
  await sql.end()
})

const product = async stock => (await request('POST', '/products', admin,
  { name: 'Чай', price: 12999, stock }, 201)).id
const stock = async id => (await request('GET', '/products')).find(p => p.id === id).stock
const put = (user, id, quantity, expected = 204) =>
  request('PUT', '/cart/' + id, user, { quantity }, expected)
const checkout = (user, expected = 201) => request('POST', '/orders', user, {}, expected)
const orders = user => request('GET', '/orders', user)
const pay = (user, id, expected = 200) =>
  request('POST', '/orders/' + id + '/pay', user, { cardToken: 'card_ok' }, expected)
const cancel = (user, id, expected = 200) =>
  request('POST', '/orders/' + id + '/cancel', user, {}, expected)

test('Вход, уникальность email и права на каталог', async () => {
  const user = await buyer('auth')
  const credentials = { email: 'AUTH@test.ru', password: 'wrongpass' }
  await request('POST', '/register', null, credentials, 409)
  await request('POST', '/login', null, credentials, 401)
  await request('GET', '/orders', null, undefined, 401)
  await request('POST', '/products', user, { name: 'Кофе', price: 1, stock: 2 }, 403)
  await request('POST', '/products', admin, { name: 'Кофе', price: 1.5, stock: 2 }, 400)
})

test('Корзина, оформление, видимость заказов и оплата', async () => {
  const a = await buyer('alice')
  const b = await buyer('bob')
  const id = await product(5)
  await put(a, id, -1, 400)
  await put(a, id, 1)
  await put(a, id, 0)
  await checkout(a, 409)
  await put(a, id, 3)
  await put(a, id, 2)
  assert.deepEqual(await request('GET', '/cart', b), [])
  assert.equal(await stock(id), 5)
  const order = await checkout(a)
  assert.equal(order.total, 25998)
  assert.equal(order.status, 'pending')
  assert.deepEqual(order.items, [{ product_id: id, name: 'Чай', price: 12999, quantity: 2 }])
  assert.equal(await stock(id), 3)
  assert.deepEqual(await request('GET', '/cart', a), [])
  assert.deepEqual(await orders(b), [])
  await pay(b, order.id, 404)
  await cancel(b, order.id, 404)
  await put(b, id, 1)
  const other = await checkout(b)
  await db.query('UPDATE products SET price = 100 WHERE id = $1', [id])
  assert.deepEqual(await orders(a), [order])
  assert.deepEqual(await orders(admin), [other, order])
  await request('POST', '/orders/' + order.id + '/pay', a, { cardToken: 'card_declined' }, 402)
  assert.equal((await orders(a))[0].status, 'pending')
  await pay(a, order.id)
  await pay(a, order.id, 409)
  await cancel(a, order.id, 409)
  assert.equal((await orders(a))[0].status, 'paid')
  assert.equal((await orders(a))[0].payment_method, 'card')
  assert.equal(await stock(id), 2)
})

test('PayPal проверяет владельца и подтверждение, после отказа можно повторить оплату', async () => {
  const user = await buyer('paypal')
  const other = await buyer('stranger')
  const item = await product(2)
  await put(user, item, 1)
  const { id } = await checkout(user)
  const path = '/orders/' + id + '/pay'
  const paypal = { method: 'paypal', approvalId: 'paypal_ok' }
  await request('POST', path, other, paypal, 404)
  await request('POST', path, user, { method: 'unknown', cardToken: 'card_ok' }, 400)
  await request('POST', path, user, { method: 'paypal', cardToken: 'card_ok' }, 400)
  await request('POST', path, user, { method: 'paypal', approvalId: 'paypal_declined' }, 402)
  const [pending] = await orders(user)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.payment_method, null)
  await request('POST', path, user, paypal)
  const [paid] = await orders(user)
  assert.equal(paid.status, 'paid')
  assert.equal(paid.payment_method, 'paypal')
  await pay(user, id, 409)
  await cancel(user, id, 409)
  assert.equal(await stock(item), 1)
})

test('При одновременной оплате картой и PayPal проходит один платёж', async () => {
  const user = await buyer('both')
  await put(user, await product(1), 1)
  const { id } = await checkout(user)
  const path = '/orders/' + id + '/pay'
  const results = await Promise.all([
    request('POST', path, user, { method: 'card', cardToken: 'card_ok' }, null),
    request('POST', path, user, { method: 'paypal', approvalId: 'paypal_ok' }, null)
  ])
  assert.deepEqual([...results].sort(), [200, 409])
  assert.equal((await orders(user))[0].payment_method, results[0] === 200 ? 'card' : 'paypal')
})

test('При нехватке товара сохраняются корзина и остатки', async () => {
  const user = await buyer('rollback')
  const first = await product(2)
  const second = await product(1)
  await put(user, first, 2)
  await put(user, second, 2)
  await checkout(user, 409)
  assert.equal(await stock(first), 2)
  assert.equal((await request('GET', '/cart', user)).length, 2)
  assert.deepEqual(await orders(user), [])
  await put(user, second, 1)
  const { id } = await checkout(user)
  assert.equal(await stock(first), 0)
  await cancel(user, id)
  await cancel(user, id, 409)
  await pay(user, id, 409)
  assert.equal((await orders(user))[0].status, 'cancelled')
  assert.equal(await stock(first), 2)
  assert.equal(await stock(second), 1)
})

test('Последний товар достаётся одному покупателю, оплата и отмена взаимоисключающие', async () => {
  const a = await buyer('race1')
  const b = await buyer('race2')
  const id = await product(1)
  await put(a, id, 1)
  await put(b, id, 1)
  const results = await Promise.all([checkout(a, null), checkout(b, null)])
  const winner = results[0] === 201 ? a : b
  assert.deepEqual(results.sort(), [201, 409])
  assert.equal(await stock(id), 0)
  const [order] = await orders(winner)
  const statuses = await Promise.all([pay(winner, order.id, null), cancel(winner, order.id, null)])
  assert.deepEqual([...statuses].sort(), [200, 409])
  const paid = statuses[0] === 200
  assert.equal((await orders(winner))[0].status, paid ? 'paid' : 'cancelled')
  assert.equal(await stock(id), paid ? 0 : 1)
})
