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

const deliveryAddress = { region: 'Москва', street: 'Тверская, 1' }

async function buyer(name, region = 'Москва') {
  const credentials = { email: name + '@test.ru', password: 'password' }
  const user = await request('POST', '/register', null, { ...credentials, region, role: 'admin' }, 201)
  assert.equal(user.role, 'buyer')
  assert.equal(user.region, region)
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

const product = async (stock, currency, price = 12999) => (await request('POST', '/products', admin,
  { name: 'Чай', price, stock, currency }, 201)).id
const stock = async id => (await request('GET', '/products')).find(p => p.id === id).stock
const put = (user, id, quantity, expected = 204) =>
  request('PUT', '/cart/' + id, user, { quantity }, expected)
const checkout = (user, expected = 201) => request('POST', '/orders', user, { deliveryAddress }, expected)
const orders = user => request('GET', '/orders', user)
const pay = (user, id, expected = 200) =>
  request('POST', '/orders/' + id + '/pay', user, { cardToken: 'card_ok' }, expected)
const reason = 'Изменились планы'
const cancel = (user, id, expected = 200, text = reason) =>
  request('POST', '/orders/' + id + '/cancel', user, { reason: text }, expected)
const assemble = (user, id, expected = 200) =>
  request('POST', '/orders/' + id + '/start-assembly', user, {}, expected)
const deliver = (user, id, expected = 200) =>
  request('POST', '/orders/' + id + '/deliver', user, {}, expected)
const notifications = user => request('GET', '/notifications', user)
const refunds = async id => (await db.query(
  'SELECT provider, provider_ref, amount, currency, reason FROM refunds WHERE order_id = $1', [id])).rows

test('Вход, уникальность email и права на каталог', async () => {
  const user = await buyer('auth')
  const credentials = { email: 'AUTH@test.ru', password: 'wrongpass' }
  await request('POST', '/register', null, { ...credentials, region: 'Москва' }, 409)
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
  assert.equal(order.currency, 'RUB')
  assert.deepEqual(order.items, [{ product_id: id, name: 'Чай', price: 12999, currency: 'RUB', quantity: 2, returned_quantity: 0 }])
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
  const payment = await pay(a, order.id)
  await pay(a, order.id, 409)
  assert.equal((await orders(a))[0].status, 'paid')
  assert.equal((await orders(a))[0].payment_method, 'card')
  assert.equal(await stock(id), 2)
  await cancel(b, order.id, 404)
  const result = await cancel(a, order.id)
  assert.deepEqual(result.refund, { provider: 'card', amount: 25998, currency: 'RUB', reason })
  assert.deepEqual(await refunds(order.id), [
    { provider: 'card', provider_ref: 'card-refund-payment-' + payment.payment_id, amount: '25998', currency: 'RUB', reason }
  ])
  assert.equal(await stock(id), 4)
  assert.equal((await notifications(a))[0].order_id, order.id)
  assert.deepEqual(await notifications(b), [])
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
  const payment = await request('POST', path, user, paypal)
  const [paid] = await orders(user)
  assert.equal(paid.status, 'paid')
  assert.equal(paid.payment_method, 'paypal')
  await pay(user, id, 409)
  const results = await Promise.all([cancel(user, id, null), cancel(user, id, null)])
  assert.deepEqual(results.sort(), [200, 409])
  assert.deepEqual(await refunds(id), [
    { provider: 'paypal', provider_ref: 'paypal-refund-payment-' + payment.payment_id, amount: '12999', currency: 'RUB', reason }
  ])
  assert.equal((await orders(user))[0].payment_method, 'paypal')
  assert.equal((await orders(user))[0].status, 'cancelled')
  assert.equal(await stock(item), 2)
  const messages = await notifications(user)
  assert.equal(messages.length, 1)
  assert.match(messages[0].message, /PayPal/)
  assert.ok(messages[0].message.includes(reason))
  await assemble(admin, id, 409)
  await deliver(admin, id, 409)
})

test('Неподдерживаемая валюта отклоняется, смешанная корзина сохраняется без списания', async () => {
  await request('POST', '/products', admin, { name: 'Чай', price: 100, stock: 1, currency: 'GBP' }, 400)
  const user = await buyer('mixed')
  const usd = await product(2, 'USD')
  const eur = await product(1, 'EUR')
  await put(user, usd, 2)
  await put(user, eur, 1)
  const cart = await request('GET', '/cart', user)
  assert.deepEqual(cart.map(item => item.currency), ['USD', 'EUR'])
  await checkout(user, 409)
  assert.deepEqual(await request('GET', '/cart', user), cart)
  assert.deepEqual(await orders(user), [])
  assert.equal(await stock(usd), 2)
  assert.equal(await stock(eur), 1)
})

for (const [currency, minimum] of Object.entries({ RUB: 10000, USD: 200, EUR: 200 })) {
  test(`Минимальная сумма оплаты в ${currency} для карты и PayPal`, async () => {
    const user = await buyer('minimum' + currency)
    const item = await product(1, currency, minimum - 1)
    await put(user, item, 1)
    const small = await checkout(user)
    const methods = [{ method: 'card', cardToken: 'card_ok' }, { method: 'paypal', approvalId: 'paypal_ok' }]
    for (const body of methods) {
      const result = await request('POST', '/orders/' + small.id + '/pay', user, body, 409)
      assert.ok(result.error.includes(currency))
    }
    assert.deepEqual(await orders(user), [small])
    assert.equal(await stock(item), 0)
    assert.equal((await cancel(user, small.id)).refund, null)
    assert.equal(await stock(item), 1)

    const half = await product(4, currency, minimum / 2)
    for (const body of methods) {
      await put(user, half, 2)
      const order = await checkout(user)
      const payment = await request('POST', '/orders/' + order.id + '/pay', user, body)
      assert.equal(payment.amount, minimum)
      assert.equal(payment.status, 'paid')
    }
  })
}

for (const [method, currency] of [['card', 'USD'], ['paypal', 'EUR']]) {
  test(`Оплата и возврат через ${method} сохраняют ${currency} после изменения каталога`, async () => {
    const user = await buyer(method + currency)
    const first = await product(2, currency)
    const second = await product(1, currency)
    await put(user, first, 2)
    await put(user, second, 1)
    const order = await checkout(user)
    assert.equal(order.currency, currency)
    assert.equal(order.total, 38997)
    await db.query("UPDATE products SET currency = 'RUB', price = 1 WHERE id IN ($1,$2)", [first, second])
    assert.deepEqual(await orders(user), [order])
    const payment = await request('POST', '/orders/' + order.id + '/pay', user,
      { method, cardToken: 'card_ok', approvalId: 'paypal_ok', currency: 'RUB' })
    assert.equal(payment.currency, currency)
    assert.equal(payment.amount, order.total)
    const { refund } = await cancel(user, order.id)
    assert.deepEqual(refund, { provider: method, amount: order.total, currency, reason })
    assert.equal((await refunds(order.id))[0].currency, currency)
    assert.ok((await notifications(user))[0].message.includes('389.97 ' + currency))
  })
}

test('Только администратор отмечает доставку оплаченного заказа, после доставки отмена запрещена', async () => {
  const user = await buyer('delivered')
  const item = await product(1)
  await put(user, item, 1)
  const { id } = await checkout(user)
  await deliver(admin, id, 409)
  await pay(user, id)
  await deliver(user, id, 403)
  await deliver(admin, id)
  await assemble(admin, id, 409)
  await cancel(user, id, 409)
  await cancel(admin, id, 409)
  await pay(user, id, 409)
  assert.equal((await orders(user))[0].status, 'delivered')
  assert.equal(await stock(item), 0)
  assert.deepEqual(await refunds(id), [])
  assert.deepEqual(await notifications(user), [])
})

test('При одновременной доставке и отмене проходит только одна операция', async () => {
  const user = await buyer('deliveryrace')
  const item = await product(1)
  await put(user, item, 1)
  const { id } = await checkout(user)
  await pay(user, id)
  const results = await Promise.all([deliver(admin, id, null), cancel(user, id, null)])
  const cancelled = results[1] === 200
  assert.deepEqual(results.sort(), [200, 409])
  assert.equal((await orders(user))[0].status, cancelled ? 'cancelled' : 'delivered')
  assert.equal(await stock(item), Number(cancelled))
  assert.equal((await refunds(id)).length, Number(cancelled))
  assert.equal((await notifications(user)).length, Number(cancelled))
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
  assert.deepEqual(await refunds(id), [])
  assert.equal((await notifications(user)).length, 1)
  await cancel(user, id, 409)
  await pay(user, id, 409)
  assert.equal((await orders(user))[0].status, 'cancelled')
  assert.equal(await stock(first), 2)
  assert.equal(await stock(second), 1)
})

test('Последний товар достаётся одному покупателю, при гонке оплаты и отмены деньги не теряются', async () => {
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
  assert.equal(statuses[1], 200)
  assert.ok([200, 409].includes(statuses[0]))
  assert.equal((await refunds(order.id)).length, statuses[0] === 200 ? 1 : 0)
  assert.equal((await orders(winner))[0].status, 'cancelled')
  assert.equal(await stock(id), 1)
})

test('Менеджер читает заказы, поддержка видит платежи, администратор отменяет чужие заказы', async () => {
  const manager = await buyer('manager')
  const support = await buyer('support')
  const user = await buyer('customer')
  const item = await product(3, 'EUR')
  await put(user, item, 1)
  const pending = await checkout(user)
  await put(support, item, 2)
  const paid = await checkout(support)
  const payment = await pay(support, paid.id)
  await db.query("UPDATE users SET role = 'manager' WHERE email = 'manager@test.ru'")
  await db.query("UPDATE users SET role = 'support' WHERE email = 'support@test.ru'")

  assert.deepEqual(await orders(user), [pending])
  assert.deepEqual(await orders(manager), await orders(admin))
  await request('GET', '/orders', support, undefined, 403)
  await request('GET', '/payments', user, undefined, 403)
  await request('GET', '/payments', manager, undefined, 403)
  await request('GET', '/payments', null, undefined, 401)
  const payments = await request('GET', '/payments', support)
  assert.deepEqual(payments, await request('GET', '/payments', admin))
  assert.ok(!payments.some(p => p.order_id === pending.id))
  assert.deepEqual(payments.find(p => p.order_id === paid.id), {
    payment_id: payment.payment_id, order_id: paid.id, provider: 'card', currency: 'EUR', amount: 25998, refunded_amount: 0, status: 'paid'
  })
  await pay(manager, pending.id, 403)
  await cancel(support, paid.id, 403)
  await cancel(support, pending.id, 403)
  await cancel(user, paid.id, 404)
  await deliver(manager, paid.id, 403)
  assert.deepEqual(await refunds(paid.id), [])
  assert.equal(await stock(item), 0)

  await cancel(admin, pending.id, 200, 'Ошибка в адресе')
  assert.ok((await notifications(user))[0].message.includes('Ошибка в адресе'))
  assert.deepEqual(await refunds(pending.id), [])
  assert.equal((await notifications(user))[0].order_id, pending.id)
  const result = await cancel(admin, paid.id, 200, 'Товар повреждён')
  assert.deepEqual(result.refund, { provider: 'card', currency: 'EUR', amount: 25998, reason: 'Товар повреждён' })
  assert.ok((await notifications(support))[0].message.includes('Товар повреждён'))
  assert.equal((await notifications(support))[0].order_id, paid.id)
  assert.deepEqual(await notifications(admin), [])
  assert.equal(await stock(item), 3)
  const updated = await request('GET', '/payments', support)
  assert.equal(updated.find(p => p.order_id === paid.id).status, 'refunded')
})

test('Начало сборки до и после оплаты запрещает отмену для всех', async () => {
  const user = await buyer('assembly')
  const item = await product(2)
  for (const paid of [false, true]) {
    await put(user, item, 1)
    const { id, assembly_started } = await checkout(user)
    assert.equal(assembly_started, false)
    if (paid) await pay(user, id)
    await assemble(user, id, 403)
    await assemble(admin, id)
    await assemble(admin, id, 409)
    const [order] = await orders(user)
    assert.equal(order.assembly_started, true)
    assert.equal(order.status, paid ? 'paid' : 'pending')
    await cancel(user, id, 409)
    await cancel(admin, id, 409)
    if (!paid) {
      await pay(user, id)
      await cancel(user, id, 409)
    }
    assert.deepEqual(await refunds(id), [])
    await deliver(admin, id)
  }
  assert.equal(await stock(item), 0)
  assert.deepEqual(await notifications(user), [])
})

test('Без непустой текстовой причины отмена не выполняется', async () => {
  const user = await buyer('reason')
  const item = await product(1)
  await put(user, item, 1)
  const { id } = await checkout(user)
  await request('POST', '/orders/' + id + '/cancel', user, {}, 400)
  await pay(user, id)
  await cancel(admin, id, 400, '   ')
  await cancel(user, id, 400, 42)
  assert.equal((await orders(user))[0].status, 'paid')
  assert.equal(await stock(item), 0)
  assert.deepEqual(await refunds(id), [])
  assert.deepEqual(await notifications(user), [])
})

test('При одновременной сборке и отмене проходит одна операция', async () => {
  const user = await buyer('assemblyrace')
  const item = await product(1)
  await put(user, item, 1)
  const { id } = await checkout(user)
  await pay(user, id)
  const results = await Promise.all([assemble(admin, id, null), cancel(user, id, null)])
  const cancelled = results[1] === 200
  assert.deepEqual(results.sort(), [200, 409])
  const [order] = await orders(user)
  assert.equal(order.assembly_started, !cancelled)
  assert.equal(order.status, cancelled ? 'cancelled' : 'paid')
  assert.equal(await stock(item), Number(cancelled))
  assert.equal((await refunds(id)).length, Number(cancelled))
  assert.equal((await notifications(user)).length, Number(cancelled))
})

test('Скидка за сумму действует только выше 5000 RUB и рассчитывается по всему заказу', async () => {
  const user = await buyer('volume')
  const item = await product(4, 'RUB', 250000)
  await put(user, item, 2)
  const exact = await checkout(user)
  assert.equal(exact.discount, 0)
  assert.equal(exact.total, 500000)

  await put(user, item, 2)
  await put(user, await product(1, 'RUB', 1), 1)
  const order = await checkout(user)
  assert.equal(order.subtotal, 500001)
  assert.equal(order.discount, 50000)
  assert.equal(order.total, 450001)
  assert.equal((await pay(user, order.id)).amount, order.total)
  assert.equal((await cancel(user, order.id)).refund.amount, order.total)

  await put(user, await product(1, 'USD', 600000), 1)
  const other = await request('POST', '/orders', user, { deliveryAddress, promoCode: 'UNKNOWN' }, 201)
  assert.equal(other.total, 600000)
})

test('SALE20 заменяет скидку 10% и учитывается в платеже, возврате и уведомлении', async () => {
  const user = await buyer('sale20')
  await put(user, await product(1, 'RUB', 600003), 1)
  const order = await request('POST', '/orders', user, { deliveryAddress, promoCode: 'SALE20', discount: 600003 }, 201)
  assert.equal(order.promo_code, 'SALE20')
  assert.equal(order.subtotal, 600003)
  assert.equal(order.discount, 120001)
  assert.equal(order.total, 480002)
  assert.deepEqual(await orders(user), [order])
  const payment = await request('POST', '/orders/' + order.id + '/pay', user,
    { method: 'paypal', approvalId: 'paypal_ok' })
  assert.equal(payment.amount, 480002)
  const payments = await request('GET', '/payments', admin)
  assert.equal(payments.find(p => p.order_id === order.id).amount, 480002)
  assert.equal((await cancel(user, order.id)).refund.amount, 480002)
  assert.equal((await refunds(order.id))[0].amount, '480002')
  assert.ok((await notifications(user))[0].message.includes('4800.02 RUB'))
})

test('Минимум оплаты проверяется после скидки во всех валютах', async () => {
  const user = await buyer('promominimum')
  for (const [currency, minimum] of Object.entries({ RUB: 10000, USD: 200, EUR: 200 })) {
    for (const delta of [-1, 0]) {
      await put(user, await product(1, currency, minimum * 1.25 + delta), 1)
      const order = await request('POST', '/orders', user, { deliveryAddress, promoCode: 'SALE20' }, 201)
      assert.equal(order.total, minimum + delta)
      await pay(user, order.id, delta === 0 ? 200 : 409)
    }
  }
})

test('Частичная оплата со скидкой разными способами и возврат каждого платежа', async () => {
  const user = await buyer('split')
  const item = await product(1, 'USD', 1000)
  await put(user, item, 1)
  const order = await request('POST', '/orders', user, { deliveryAddress, promoCode: 'SALE20' }, 201)
  const path = '/orders/' + order.id + '/pay'
  for (const amount of [0, -1, 1.5, '100', null]) {
    await request('POST', path, user, { cardToken: 'card_ok', amount }, 400)
  }
  const first = await request('POST', path, user, { cardToken: 'card_ok', amount: 100 })
  assert.equal(first.status, 'pending')
  assert.equal(first.remaining, 700)
  await deliver(admin, order.id, 409)
  await request('POST', path, user, { method: 'paypal', approvalId: 'paypal_declined', amount: 300 }, 402)
  await request('POST', path, user, { cardToken: 'card_ok', amount: 701 }, 409)
  assert.equal((await orders(user))[0].paid_amount, 100)
  const second = await request('POST', path, user, { method: 'paypal', approvalId: 'paypal_ok', amount: 699 })
  assert.equal(second.remaining, 1)
  const last = await pay(user, order.id)
  assert.equal(last.amount, 1)
  assert.equal(last.paid_amount, 800)
  assert.equal(last.status, 'paid')
  assert.equal((await orders(user))[0].status, 'paid')
  await pay(user, order.id, 409)

  const result = await cancel(admin, order.id)
  assert.deepEqual(result.refunds, [
    { payment_id: first.payment_id, provider: 'card', amount: 100, currency: 'USD', reason },
    { payment_id: second.payment_id, provider: 'paypal', amount: 699, currency: 'USD', reason },
    { payment_id: last.payment_id, provider: 'card', amount: 1, currency: 'USD', reason }
  ])
  await cancel(user, order.id, 409)
  assert.equal((await refunds(order.id)).length, 3)
  const payments = (await request('GET', '/payments', admin)).filter(p => p.order_id === order.id)
  assert.deepEqual(payments.map(p => p.amount), [1, 699, 100])
  assert.ok(payments.every(p => p.status === 'refunded'))
  assert.equal((await notifications(user)).length, 1)
  assert.equal(await stock(item), 1)
})

test('Отмена до полной оплаты возвращает только успешные платежи', async () => {
  const user = await buyer('partial')
  const item = await product(1)
  await put(user, item, 1)
  const { id } = await checkout(user)
  const path = '/orders/' + id + '/pay'
  await request('POST', path, user, { cardToken: 'card_ok', amount: 1000 })
  await request('POST', path, user, { cardToken: 'card_declined', amount: 500 }, 402)
  await request('POST', path, user, { method: 'paypal', approvalId: 'paypal_ok', amount: 2000 })
  const result = await cancel(user, id)
  assert.deepEqual(result.refunds.map(r => r.amount), [1000, 2000])
  assert.equal((await refunds(id)).length, 2)
  assert.equal(await stock(item), 1)
  await pay(user, id, 409)
})

test('Два параллельных частичных платежа не могут превысить итог', async () => {
  const user = await buyer('splitrace')
  await put(user, await product(1, 'RUB', 10000), 1)
  const { id } = await checkout(user)
  const path = '/orders/' + id + '/pay'
  const partial = () => request('POST', path, user, { cardToken: 'card_ok', amount: 6000 }, null)
  const results = await Promise.all([partial(), partial()])
  assert.deepEqual(results.sort(), [200, 409])
  assert.equal((await orders(user))[0].paid_amount, 6000)
  const last = await request('POST', path, user, { cardToken: 'card_ok', amount: 4000 })
  assert.equal(last.status, 'paid')
  assert.equal(last.remaining, 0)
  await deliver(admin, id)
})

test('Регион обязателен при регистрации и в адресе доставки', async () => {
  await request('POST', '/register', null, { email: 'none@test.ru', password: 'password' }, 400)
  const user = await buyer('address')
  const item = await product(1)
  await put(user, item, 1)
  await request('POST', '/orders', user, { region: 'Москва' }, 400)
  await request('POST', '/orders', user, { deliveryAddress: { region: '  ' } }, 400)
  assert.equal(await stock(item), 1)
  assert.equal((await checkout(user)).delivery_region, 'Москва')
})

test('Права сотрудников определяет регион доставки, покупатель видит только свои заказы', async () => {
  const manager = await buyer('regionmanager', 'Татарстан')
  const support = await buyer('regionsupport', 'Татарстан')
  const otherAdmin = await buyer('regionadmin', 'Татарстан')
  const customer = await buyer('regionbuyer', 'Москва')
  const other = await buyer('regionother', 'Татарстан')
  const item = await product(4)
  const localAddress = { region: 'Татарстан', city: 'Казань', street: 'Кремлёвская, 1' }
  await put(customer, item, 1)
  const local = await request('POST', '/orders', customer,
    { deliveryAddress: localAddress, delivery_region: 'Москва' }, 201)
  assert.equal(local.delivery_region, 'Татарстан')
  assert.deepEqual(local.delivery_address, localAddress)
  await put(customer, item, 1)
  const remote = await checkout(customer)
  await put(other, item, 1)
  const second = await request('POST', '/orders', other, { deliveryAddress: localAddress }, 201)
  await put(otherAdmin, item, 1)
  const ownRemote = await checkout(otherAdmin)
  for (const [token, role] of [[manager, 'manager'], [support, 'support'], [otherAdmin, 'admin']]) {
    await db.query('UPDATE users SET role = $1 WHERE id = (SELECT user_id FROM sessions WHERE token = $2)',
      [role, token])
  }
  assert.deepEqual(await orders(customer), [remote, local])
  assert.deepEqual(await orders(other), [second])
  assert.deepEqual(await orders(manager), [second, local])
  assert.deepEqual(await orders(otherAdmin), [second, local])
  assert.ok(!(await orders(admin)).some(o => o.id === local.id))
  await pay(customer, remote.id)
  await request('POST', '/orders/' + local.id + '/pay', customer, { cardToken: 'card_ok', amount: 100 })
  await pay(customer, local.id)
  const payments = await request('GET', '/payments', support)
  assert.deepEqual(payments.map(p => p.order_id), [local.id, local.id])
  assert.deepEqual(await request('GET', '/payments', otherAdmin), payments)
  assert.ok(!(await request('GET', '/payments', admin)).some(p => p.order_id === local.id))
  await cancel(manager, remote.id, 404)
  await cancel(otherAdmin, remote.id, 404)
  await cancel(otherAdmin, ownRemote.id, 404)
  await cancel(admin, local.id, 404)
  await cancel(other, local.id, 404)
  await cancel(support, local.id, 403)
  await assemble(admin, local.id, 409)
  await deliver(admin, local.id, 409)
  assert.equal(await stock(item), 0)
  assert.deepEqual(await refunds(local.id), [])
  const result = await cancel(manager, local.id)
  assert.equal(result.refunds.length, 2)
  assert.equal((await notifications(customer))[0].order_id, local.id)
  await cancel(otherAdmin, second.id)
  await cancel(customer, remote.id)
  assert.equal(await stock(item), 3)
})

const returnItems = (user, id, items, expected = 200) =>
  request('POST', '/orders/' + id + '/refunds', user, { items, reason: 'Не подошло' }, expected)

test('Менеджер возвращает товары по ценам заказа, остаток при отмене возвращается один раз', async () => {
  const manager = await buyer('returnmanager')
  const support = await buyer('returnsupport')
  const remote = await buyer('returnremote', 'Татарстан')
  await db.query("UPDATE users SET role = 'manager' WHERE email IN ('returnmanager@test.ru','returnremote@test.ru')")
  await db.query("UPDATE users SET role = 'support' WHERE email = 'returnsupport@test.ru'")
  const user = await buyer('returnbuyer')
  const first = await product(2, 'EUR', 1000)
  const second = await product(1, 'EUR', 500)
  await put(user, first, 2)
  await put(user, second, 1)
  const { id } = await request('POST', '/orders', user, { deliveryAddress, promoCode: 'SALE20' }, 201)
  const line = { product_id: first, quantity: 1 }
  await returnItems(admin, id, [line], 409)
  const card = await request('POST', '/orders/' + id + '/pay', user, { cardToken: 'card_ok', amount: 300 })
  const paypal = await request('POST', '/orders/' + id + '/pay', user, { method: 'paypal', approvalId: 'paypal_ok' })
  await db.query('UPDATE products SET price = 20 WHERE id = $1', [first])
  await returnItems(user, id, [line], 403)
  await returnItems(support, id, [line], 403)
  await returnItems(remote, id, [line], 404)
  await returnItems(manager, id, [], 400)
  await returnItems(manager, id, [line, line], 400)
  await returnItems(manager, id, [line, { product_id: 999999, quantity: 1 }], 400)
  await returnItems(manager, id, [{ ...line, quantity: -1 }], 400)
  assert.equal(await stock(first), 0)
  assert.deepEqual(await refunds(id), [])
  const result = await returnItems(manager, id, [line])
  assert.equal(result.amount, 800)
  assert.equal(result.status, 'paid')
  assert.deepEqual(result.refunds.map(r => [r.payment_id, r.amount, r.currency, r.reason]),
    [[card.payment_id, 300, 'EUR', 'Не подошло'], [paypal.payment_id, 500, 'EUR', 'Не подошло']])
  assert.equal(await stock(first), 1)
  assert.equal(await stock(second), 0)
  assert.equal((await orders(user))[0].items[0].returned_quantity, 1)
  const payments = (await request('GET', '/payments', support)).filter(p => p.order_id === id)
  assert.deepEqual(payments.map(p => [p.status, p.refunded_amount]), [['partially_refunded', 500], ['refunded', 300]])
  await returnItems(admin, id, [{ ...line, quantity: 2 }], 409)
  const other = await returnItems(admin, id, [{ product_id: second, quantity: 1 }])
  assert.equal(other.amount, 400)
  assert.equal((await cancel(user, id)).refund.amount, 800)
  assert.equal(await stock(first), 2)
  assert.equal(await stock(second), 1)
  assert.equal((await notifications(user)).length, 3)
  await returnItems(admin, id, [line], 409)
  assert.equal((await refunds(id)).reduce((sum, r) => sum + Number(r.amount), 0), 2000)
})

test('Частичная оплата ограничивает сумму возврата, запрос выполняется целиком', async () => {
  const user = await buyer('limitedreturn')
  const item = await product(3, 'RUB', 5000)
  await put(user, item, 3)
  const { id } = await checkout(user)
  await request('POST', '/orders/' + id + '/pay', user, { cardToken: 'card_ok', amount: 7000 })
  const line = { product_id: item, quantity: 1 }
  await returnItems(admin, id, [{ ...line, quantity: 2 }], 409)
  assert.equal(await stock(item), 0)
  assert.equal((await returnItems(admin, id, [line])).amount, 5000)
  await returnItems(admin, id, [line], 409)
  assert.equal(await stock(item), 1)
  assert.equal((await cancel(user, id)).refund.amount, 2000)
  assert.equal(await stock(item), 3)
})

test('Возвраты после доставки учитывают округление и не дублируют последнюю позицию', async () => {
  const user = await buyer('roundreturn')
  const first = await product(2, 'RUB', 200005)
  const second = await product(1, 'RUB', 200005)
  await put(user, first, 2)
  await put(user, second, 1)
  const order = await checkout(user)
  assert.equal(order.total, 540013)
  await pay(user, order.id)
  await deliver(admin, order.id)
  const line = { product_id: first, quantity: 1 }
  const result = await returnItems(admin, order.id, [line, { product_id: second, quantity: 1 }])
  assert.equal(result.amount, 360009)
  const one = () => returnItems(admin, order.id, [line], null)
  assert.deepEqual((await Promise.all([one(), one()])).sort(), [200, 409])
  assert.equal((await refunds(order.id)).reduce((sum, r) => sum + Number(r.amount), 0), order.total)
  assert.equal((await orders(user))[0].status, 'delivered')
  assert.equal(await stock(first), 2)
  assert.equal(await stock(second), 1)
})
