const { before, after, test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { Pool } = require('pg')
const { createApp } = require('../dist/app')
const { PgUsers } = require('../dist/users/infrastructure/postgres')

const schema = 'shop_test_' + randomUUID().replaceAll('-', '')
const root = new Pool({connectionString: process.env.DATABASE_URL})
const pool = new Pool({connectionString: process.env.DATABASE_URL, options: '-c search_path=' + schema})
let server, url, admin
const password = 'Example-password'
const cancellationReason = 'Изменились планы'

async function request(method, path, token, body) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(url + path, { method, headers, body: JSON.stringify(body) })
  return {status: response.status, data: response.status === 204 ? undefined : await response.json()}
}
const localAddress = {region:'Москва', line:'ул. Лесная, д. 1'}
function placeOrder(token, body = {}) {
  return request('POST','/orders',token,{deliveryAddress:localAddress, ...body})
}
async function account(region = localAddress.region) {
  const email = randomUUID() + '@example.com'
  const result = await request('POST', '/auth/register', null, {email,password,region,role:'admin'})
  assert.equal(result.status,201)
  assert.equal(result.data.role,'buyer')
  assert.deepEqual(Object.keys(result.data).sort(), ['email','id','region','role'])
  const login = await request('POST','/auth/login',null,{email,password})
  assert.equal(login.status,200)
  return {email, token: login.data.token, id: result.data.id}
}
async function product(stock, priceKopecks = 1099, currency) {
  const result = await request('POST','/products',admin,{name:'Чай', priceKopecks, stock, currency})
  assert.equal(result.status,201)
  assert.equal(result.data.currency,currency ?? 'RUB')
  return result.data
}
async function quantity(token, id, n) {
  return request('PUT','/cart/items/' + id,token,{quantity:n})
}
async function stock(id) {
  const {data} = await request('GET','/products')
  return data.find(p => p.id === id).stock
}
before(async () => {
  await root.query('CREATE SCHEMA ' + schema)
  const app = await createApp(pool)
  server = app.listen(Number(process.env.PORT), '127.0.0.1')
  await once(server,'listening')
  url = 'http://127.0.0.1:' + server.address().port
  const operator = await account()
  await new PgUsers(pool).setRole(operator.email,'admin')
  admin = operator.token
})
after(async () => {
  try {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await pool.end()
    await root.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
  } finally { await root.end() }
})

test('регистрация, проверка пароля, защита корзины и управление каталогом', async () => {
  const {email,token} = await account()
  assert.equal((await request('POST','/auth/register',null,{email:email.toUpperCase(),password,region:localAddress.region})).status,409)
  assert.equal((await request('POST','/auth/login',null,{email,password:'incorrect'})).status,401)
  assert.equal((await request('GET','/cart')).status,401)
  assert.equal((await request('POST','/products',token,{name:'A',stock:1,priceKopecks:10})).status,403)
  assert.equal((await request('POST','/products',admin,{name:'A',stock:1,priceKopecks:1.5})).status,400)
  const item = await product(5)
  assert.equal((await quantity(token,item.id,-1)).status,400)
  await quantity(token,item.id,2)
  await quantity(token,item.id,3)
  assert.deepEqual((await request('GET','/cart',token)).data,[{productId:item.id,quantity:3}])
  await quantity(token,item.id,0)
  assert.equal((await placeOrder(token)).status,409)
})

test('оформление, изоляция покупателей, отклонение и успешная оплата', async () => {
  const buyer = await account()
  const other = await account()
  const item = await product(5, 5099)
  await quantity(buyer.token,item.id,2)
  const checkout = await placeOrder(buyer.token)
  assert.equal(checkout.status,201)
  const order = checkout.data
  assert.equal(order.status,'pending')
  assert.equal(order.totalKopecks,10198)
  assert.equal(order.currency,'RUB')
  assert.deepEqual(order.items,[{productId:item.id,quantity:2,name:item.name,priceKopecks:5099}])
  assert.equal(await stock(item.id),3)
  assert.deepEqual((await request('GET','/cart',buyer.token)).data,[])
  assert.deepEqual((await request('GET','/orders',other.token)).data,[])
  assert.deepEqual((await request('GET','/orders',buyer.token)).data,[order])
  assert.ok((await request('GET','/orders',admin)).data.some(o => o.id === order.id))
  const path = '/orders/' + order.id
  assert.equal((await request('POST',path+'/deliver',admin)).status,409)
  assert.equal((await request('POST',path+'/pay',other.token,{cardToken:'card_success'})).status,404)
  assert.equal((await request('POST',path+'/cancel',other.token,{reason: cancellationReason})).status,404)
  assert.equal((await request('POST',path+'/pay',buyer.token,{cardToken:'card_declined'})).status,402)
  assert.equal((await request('POST',path+'/pay',buyer.token,{cardToken:'card_success'})).data.status,'paid')
  assert.equal((await request('POST',path+'/pay',buyer.token,{cardToken:'card_success'})).status,409)
  assert.equal((await request('POST',path+'/deliver',buyer.token)).status,403)
  assert.equal((await request('POST',path+'/deliver',admin)).data.status,'delivered')
  assert.equal((await request('POST',path+'/cancel',buyer.token,{reason: cancellationReason})).status,409)
  assert.equal((await request('POST',path+'/cancel',admin,{reason: cancellationReason})).status,409)
  assert.equal((await pool.query('SELECT FROM refunds JOIN payments ON payments.id=refunds.payment_id WHERE order_id=$1',[order.id])).rowCount,0)
  assert.equal((await pool.query('SELECT FROM cancellation_notifications WHERE order_id=$1',[order.id])).rowCount,0)
  assert.equal(await stock(item.id),3)
})

test('нехватка второго товара откатывает оформление, отмена возвращает оба остатка один раз', async () => {
  const {token} = await account()
  const [a,b] = (await Promise.all([product(3),product(3)])).sort((a,b) => a.id.localeCompare(b.id))
  await quantity(token,a.id,2)
  await quantity(token,b.id,4)
  assert.equal((await placeOrder(token)).status,409)
  assert.equal(await stock(a.id),3)
  assert.equal(await stock(b.id),3)
  assert.equal((await request('GET','/cart',token)).data.length,2)
  assert.deepEqual((await request('GET','/orders',token)).data,[])
  await quantity(token,b.id,1)
  const {data} = await placeOrder(token)
  const path = '/orders/'+data.id
  const cancel = () => request('POST',path+'/cancel',token,{reason: cancellationReason})
  const results = await Promise.all([cancel(),cancel()])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  assert.equal(results.find(r=>r.status===200).data.status,'cancelled')
  assert.equal((await pool.query('SELECT FROM refunds JOIN payments ON payments.id=refunds.payment_id WHERE order_id=$1',[data.id])).rowCount,0)
  const notice = await pool.query('SELECT message FROM cancellation_notifications WHERE order_id=$1',[data.id])
  assert.equal(notice.rowCount,1)
  assert.ok(notice.rows[0].message.includes(cancellationReason))
  assert.equal((await request('POST',path+'/pay',token,{cardToken:'card_success'})).status,409)
  assert.equal(await stock(a.id),3)
  assert.equal(await stock(b.id),3)
})

test('при одновременной покупке последней единицы оформляется только один заказ', async () => {
  const buyers = await Promise.all([account(),account()])
  const item = await product(1)
  await Promise.all(buyers.map(b => quantity(b.token,item.id,1)))
  const results = await Promise.all(buyers.map(b => placeOrder(b.token)))
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409])
  assert.equal(await stock(item.id),0)
  const loser = buyers[results.findIndex(r=>r.status===409)]
  assert.deepEqual((await request('GET','/cart',loser.token)).data,[{productId:item.id,quantity:1}])
})

test('покупатель выбирает PayPal, после отказа может повторить оплату или сменить способ', async () => {
  const {token} = await account()
  const item = await product(2, 10000)
  async function checkout() {
    await quantity(token,item.id,1)
    const result = await placeOrder(token)
    assert.equal(result.status,201)
    return '/orders/' + result.data.id + '/pay'
  }
  const path = await checkout()
  const pay = body => request('POST',path,token,body)
  assert.equal((await pay({method:'unknown',cardToken:'card_success'})).status,400)
  assert.equal((await pay({method:'paypal',cardToken:'card_success'})).status,400)
  const declined = {method:'paypal',approvalToken:'paypal_declined'}
  assert.equal((await pay(declined)).status,402)
  assert.equal((await request('GET','/orders',token)).data[0].status,'pending')
  const success = await pay({method:'paypal',approvalToken:'paypal_success'})
  assert.equal(success.status,200)
  assert.equal(success.data.status,'paid')
  const card = {method:'card',cardToken:'card_success'}
  assert.equal((await pay(card)).status,409)
  const nextPath = await checkout()
  assert.equal((await request('POST',nextPath,token,declined)).status,402)
  assert.equal((await request('POST',nextPath,token,card)).data.status,'paid')
})

for (const method of ['card','paypal']) {
  test('отмена оплаченного заказа возвращает деньги через ' + method + ' ровно один раз', async () => {
    const buyer = await account()
    const currency = method === 'card' ? 'USD' : 'EUR'
    const item = await product(5, 1234, currency)
    await quantity(buyer.token, item.id, 3)
    const {data: order} = await placeOrder(buyer.token,{promoCode:'SALE20'})
    assert.equal(order.discountKopecks,740)
    assert.equal(order.totalKopecks,2962)
    assert.equal(order.currency,currency)
    const path = '/orders/' + order.id
    const choice = method === 'card' ? {cardToken:'card_success'} : {method, approvalToken:'paypal_success'}
    assert.equal((await request('POST',path+'/pay',buyer.token,choice)).status,200)
    const cancel = () => request('POST',path+'/cancel',method === 'paypal' ? admin : buyer.token,{reason: cancellationReason})
    const results = await Promise.all([cancel(),cancel()])
    assert.deepEqual(results.map(r => r.status).sort(),[200,409])
    assert.equal(results.find(r => r.status===200).data.status,'cancelled')
    assert.equal((await request('POST',path+'/deliver',admin)).status,409)
    assert.equal(await stock(item.id),5)
    const refunds = await pool.query(
      'SELECT payment_id,method,currency,amount_kopecks::integer AS amount,provider_reference,reason FROM refunds JOIN payments ON payments.id=refunds.payment_id WHERE order_id=$1',
      [order.id])
    const paymentId = refunds.rows[0].payment_id
    assert.deepEqual(refunds.rows,[{payment_id:paymentId,method,currency,amount:2962,provider_reference:method+'-refund-'+paymentId,reason:cancellationReason}])
    const messages = await pool.query('SELECT user_id,message FROM cancellation_notifications WHERE order_id=$1',[order.id])
    assert.equal(messages.rowCount,1)
    assert.equal(messages.rows[0].user_id,buyer.id)
    assert.ok(messages.rows[0].message.includes(cancellationReason))
    assert.ok(messages.rows[0].message.includes('29.62 ' + currency))
  })
}

test('валюта проверяется при создании товара, смешанная корзина сохраняется целиком', async () => {
  const {token} = await account()
  assert.equal((await request('POST','/products',admin,{name:'Tea', priceKopecks:10, stock:3, currency:'GBP'})).status,400)
  const usd = await product(3, 125, 'USD')
  const eur = await product(2, 100, 'EUR')
  await quantity(token,usd.id,2)
  await quantity(token,eur.id,1)
  const cart = (await request('GET','/cart',token)).data
  assert.equal((await placeOrder(token)).status,409)
  assert.deepEqual((await request('GET','/cart',token)).data,cart)
  assert.deepEqual((await request('GET','/orders',token)).data,[])
  assert.equal(await stock(usd.id),3)
  assert.equal(await stock(eur.id),2)
  await quantity(token,eur.id,0)
  const extra = await product(1, 75, 'USD')
  await quantity(token,extra.id,1)
  const {data, status} = await placeOrder(token)
  assert.equal(status,201)
  assert.equal(data.totalKopecks,325)
  assert.equal(data.currency,'USD')
})

test('менеджер видит чужие заказы, поддержка читает платежи и не может инициировать возврат', async () => {
  const [buyer, manager, support] = await Promise.all([account(), account(), account()])
  const users = new PgUsers(pool)
  await users.setRole(manager.email,'manager')
  await users.setRole(support.email,'support')
  const item = await product(2, 299, 'EUR')
  async function checkout(user) {
    await quantity(user.token,item.id,1)
    const result = await placeOrder(user.token)
    assert.equal(result.status,201)
    return result.data
  }
  const pending = await checkout(buyer)
  const paid = await checkout(support)
  const payPath = '/orders/' + paid.id
  assert.equal((await request('POST',payPath+'/pay',support.token,{cardToken:'card_success'})).status,200)
  assert.deepEqual((await request('GET','/orders',buyer.token)).data,[pending])
  const orders = (await request('GET','/orders',manager.token)).data
  assert.ok([pending.id, paid.id].every(id => orders.some(order => order.id === id)))
  assert.equal((await request('GET','/payments')).status,401)
  for (const token of [buyer.token, manager.token]) {
    assert.equal((await request('GET','/payments',token)).status,403)
  }
  async function entry() {
    const result = await request('GET','/payments',support.token)
    assert.equal(result.status,200)
    return result.data.find(p => p.orderId === paid.id)
  }
  assert.equal((await request('POST',payPath+'/cancel',support.token,{reason: cancellationReason})).status,403)
  const {paymentId, ...details} = await entry()
  assert.ok(paymentId)
  assert.deepEqual(details,{orderId:paid.id,method:'card',minorUnits:299,currency:'EUR',refunded:false,refundedKopecks:0})
  assert.equal(await stock(item.id),0)
  assert.equal((await request('POST',payPath+'/cancel',admin,{reason: cancellationReason})).status,200)
  assert.equal((await entry()).refunded,true)
  assert.equal((await request('POST','/orders/'+pending.id+'/cancel',admin,{reason: cancellationReason})).status,200)
  assert.equal(await stock(item.id),2)
})

test('границы доступа определяются адресом доставки и регионом сотрудника в текущей сессии', async () => {
  const [buyer, neighbour, manager, support] = await Promise.all([account('Казань'),account('Казань'),account(),account()])
  const users = new PgUsers(pool)
  await users.setRole(manager.email,'manager')
  await users.setRole(support.email,'support')
  const item = await product(2, 20000)
  await quantity(buyer.token,item.id,1)
  assert.equal((await request('POST','/orders',buyer.token)).status,400)
  assert.equal((await placeOrder(buyer.token,{deliveryAddress:{line:'Лесная, 1'},deliveryRegion:'казань'})).status,400)
  assert.equal(await stock(item.id),2)
  const local = (await placeOrder(buyer.token,{deliveryRegion:'казань'})).data
  await quantity(buyer.token,item.id,1)
  const destination = {region:' Казань ',line:'ул. Баумана, 8'}
  const foreign = (await placeOrder(buyer.token,{deliveryAddress:destination,deliveryRegion:'москва'})).data
  assert.equal(local.deliveryRegion,'москва')
  assert.deepEqual(foreign.deliveryAddress,{region:'казань',line:destination.line})
  const cancel = (id,token) => request('POST','/orders/'+id+'/cancel',token,{reason:cancellationReason,region:'казань'})
  for (const order of [local,foreign]) {
    assert.equal((await request('POST','/orders/'+order.id+'/pay',buyer.token,{cardToken:'card_success'})).status,200)
  }
  assert.deepEqual(new Set((await request('GET','/orders',buyer.token)).data.map(o=>o.id)),new Set([local.id,foreign.id]))
  assert.deepEqual((await request('GET','/orders',neighbour.token)).data,[])
  for (const token of [manager.token,admin]) {
    const orders = (await request('GET','/orders?region=казань',token)).data
    assert.ok(orders.some(o=>o.id===local.id))
    assert.ok(orders.every(o=>o.deliveryRegion==='москва'))
    assert.equal((await cancel(foreign.id,token)).status,404)
  }
  const history = (await request('GET','/payments?region=казань',support.token)).data
  assert.ok(history.some(p=>p.orderId===local.id))
  assert.ok(!history.some(p=>p.orderId===foreign.id))
  assert.equal((await request('POST','/orders/'+foreign.id+'/start-assembly',admin)).status,404)
  assert.equal((await request('POST','/orders/'+foreign.id+'/deliver',admin)).status,404)
  assert.equal((await cancel(local.id,manager.token)).status,200)
  assert.equal(await stock(item.id),1)
  await users.setRole(manager.email,'admin','казань')
  assert.equal((await cancel(foreign.id,manager.token)).status,200)
  assert.equal(await stock(item.id),2)
})

test('начало сборки блокирует отмену до и после оплаты', async () => {
  const {token} = await account()
  const item = await product(2, 10000)
  for (const paid of [false, true]) {
    await quantity(token,item.id,1)
    const {data: order} = await placeOrder(token)
    assert.equal(order.assemblyStarted,false)
    const path = '/orders/' + order.id
    if (paid) assert.equal((await request('POST',path+'/pay',token,{cardToken:'card_success'})).status,200)
    for (const body of [undefined, {reason:'  '}, {reason:42}]) {
      assert.equal((await request('POST',path+'/cancel',token,body)).status,400)
    }
    assert.equal((await request('POST',path+'/start-assembly',token)).status,403)
    assert.equal((await request('POST',path+'/start-assembly',admin)).data.assemblyStarted,true)
    for (const actor of [token,admin]) {
      assert.equal((await request('POST',path+'/cancel',actor,{reason:cancellationReason})).status,409)
    }
    const saved = (await request('GET','/orders',token)).data.find(o => o.id === order.id)
    assert.equal(saved.assemblyStarted,true)
    assert.equal(saved.status,paid ? 'paid' : 'pending')
    assert.equal((await pool.query('SELECT FROM refunds JOIN payments ON payments.id=refunds.payment_id WHERE order_id=$1',[order.id])).rowCount,0)
    assert.equal((await pool.query('SELECT FROM cancellation_notifications WHERE order_id=$1',[order.id])).rowCount,0)
  }
  assert.equal(await stock(item.id),0)
})

test('при одновременной отмене и начале сборки проходит одна операция', async () => {
  const {token} = await account()
  const item = await product(1)
  await quantity(token,item.id,1)
  const {data: order} = await placeOrder(token)
  const path = '/orders/' + order.id
  const [cancel, assembly] = await Promise.all([
    request('POST',path+'/cancel',token,{reason:cancellationReason}),
    request('POST',path+'/start-assembly',admin)
  ])
  assert.deepEqual([cancel.status,assembly.status].sort(),[200,409])
  const saved = (await request('GET','/orders',token)).data[0]
  assert.equal(saved.assemblyStarted,assembly.status === 200)
  assert.equal(saved.status,cancel.status === 200 ? 'cancelled' : 'pending')
  assert.equal(await stock(item.id),cancel.status === 200 ? 1 : 0)
})

for (const complete of [false,true]) {
  test('возврат всех взносов при ' + (complete ? 'полной' : 'частичной') + ' оплате', async () => {
    const buyer = await account()
    const item = await product(1, 15000)
    await quantity(buyer.token,item.id,1)
    const {data: order} = await placeOrder(buyer.token,{promoCode:'SALE20'})
    assert.equal(order.totalKopecks,12000)
    const path = '/orders/'+order.id
    const pay = body => request('POST',path+'/pay',buyer.token,body)
    const card = {cardToken:'card_success'}
    const paypal = {method:'paypal',approvalToken:'paypal_success'}
    for (const invalid of [0,-1,1.5,'100',null]) {
      assert.equal((await pay({...card,amountKopecks:invalid})).status,400)
    }
    const first = await pay({...card, amountKopecks:123})
    assert.equal(first.data.status,'pending')
    assert.equal(first.data.paidKopecks,123)
    assert.equal((await pay({...card,amountKopecks:12000})).status,409)
    assert.equal((await pay({cardToken:'declined', amountKopecks:500})).status,402)
    assert.equal((await pay({...card,amountKopecks:500})).data.paidKopecks,623)
    const next = await pay(complete ? paypal : {...paypal,amountKopecks:100})
    assert.equal(next.data.status,complete ? 'paid' : 'pending')
    const paid = complete ? 12000 : 723
    assert.equal(next.data.paidKopecks,paid)
    assert.equal((await request('GET','/orders',buyer.token)).data[0].paidKopecks,paid)
    await new PgUsers(pool).setRole(buyer.email,'support')
    const cancel = token => request('POST',path+'/cancel',token,{reason:cancellationReason})
    assert.equal((await cancel(buyer.token)).status,403)
    const cancelled = await cancel(admin)
    assert.equal(cancelled.data.status,'cancelled')
    assert.equal(cancelled.data.paidKopecks,0)
    assert.equal((await cancel(admin)).status,409)
    const entries = (await request('GET','/payments',buyer.token)).data.filter(p => p.orderId === order.id)
    assert.equal(entries.length,3)
    assert.equal(new Set(entries.map(p => p.paymentId)).size,3)
    assert.deepEqual(entries.filter(p=>p.method==='card').map(p=>p.minorUnits).sort((a,b)=>a-b), [123,500])
    assert.equal(entries.find(p=>p.method==='paypal').minorUnits,paid-623)
    assert.ok(entries.every(p=>p.refunded && p.currency==='RUB'))
    const {rows} = await pool.query('SELECT message FROM cancellation_notifications WHERE order_id=$1',[order.id])
    assert.equal(rows.length,1)
    assert.ok(rows[0].message.includes(complete ? '120.00 RUB' : '7.23 RUB'))
    assert.equal(await stock(item.id),1)
  })
}

test('региональный возврат распределяет скидку и деньги между платежами, отмена возвращает остаток', async () => {
  const [buyer,manager,foreign,support] = await Promise.all([account(),account(),account('Казань'),account()])
  const users = new PgUsers(pool)
  await users.setRole(manager.email,'manager')
  await users.setRole(foreign.email,'admin')
  await users.setRole(support.email,'support')
  const item = await product(3,1234,'EUR')
  await quantity(buyer.token,item.id,3)
  const {data:order} = await placeOrder(buyer.token,{promoCode:'SALE20'})
  const path = '/orders/'+order.id
  const pay = body => request('POST',path+'/pay',buyer.token,body)
  const giveBack = (token,qty) => request('POST',path+'/refunds',token,{items:[{productId:item.id,quantity:qty}]})
  assert.equal((await pay({cardToken:'card_success',amountKopecks:1481})).status,200)
  assert.equal((await giveBack(manager.token,2)).status,409)
  assert.equal((await pay({method:'paypal',approvalToken:'paypal_success'})).data.status,'paid')
  for (const token of [buyer.token,support.token]) assert.equal((await giveBack(token,1)).status,403)
  assert.equal((await giveBack(foreign.token,1)).status,404)
  assert.equal((await giveBack(admin,0)).status,400)
  const first = await giveBack(manager.token,1)
  assert.equal(first.status,201)
  assert.equal(first.data.amountKopecks,987)
  assert.equal(await stock(item.id),1)
  const second = await giveBack(admin,1)
  assert.equal(second.data.amountKopecks,987)
  assert.equal((await giveBack(admin,2)).status,409)
  const history = (await request('GET','/payments',support.token)).data.filter(p=>p.orderId===order.id)
  assert.equal(history.length,2)
  assert.ok(history.every(p=>p.refundedKopecks>0 && !p.refunded))
  assert.equal(history.reduce((sum,p)=>sum+p.refundedKopecks,0),1974)
  const saved = (await request('GET','/orders',buyer.token)).data[0]
  assert.equal(saved.paidKopecks,988)
  assert.equal(saved.status,'paid')
  assert.equal(saved.items[0].returnedQuantity,2)
  assert.equal((await request('POST',path+'/cancel',buyer.token,{reason:cancellationReason})).status,200)
  assert.equal(await stock(item.id),3)
  assert.equal((await giveBack(admin,1)).status,409)
  const final = (await request('GET','/payments',support.token)).data.filter(p=>p.orderId===order.id)
  assert.ok(final.every(p=>p.refundedKopecks===1481 && p.refunded))
})

test('возврат при частичной оплате уменьшает остаток стоимости товаров', async () => {
  const {token} = await account()
  const item = await product(2,20000)
  await quantity(token,item.id,2)
  const {data:order} = await placeOrder(token)
  const path = '/orders/'+order.id
  await request('POST',path+'/pay',token,{cardToken:'card_success',amountKopecks:21000})
  const refund = () => request('POST',path+'/refunds',admin,{items:[{productId:item.id,quantity:1}]})
  const results = await Promise.all([refund(),refund()])
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409])
  assert.equal(await stock(item.id),1)
  const final = await request('POST',path+'/pay',token,{cardToken:'card_success'})
  assert.equal(final.data.paidKopecks,20000)
  assert.equal(final.data.status,'paid')
  assert.equal((await request('POST',path+'/deliver',admin)).status,200)
  assert.equal((await refund()).status,201)
  assert.equal(await stock(item.id),2)
  assert.equal((await refund()).status,409)
  assert.equal((await request('GET','/orders',token)).data[0].status,'delivered')
})

test('конкурирующие взносы не превышают остаток', async () => {
  const {token} = await account()
  const item = await product(1,10000)
  await quantity(token,item.id,1)
  const {data: order} = await placeOrder(token)
  const pay = () => request('POST','/orders/'+order.id+'/pay',token,{cardToken:'card_success',amountKopecks:6000})
  const results = await Promise.all([pay(),pay()])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  assert.equal((await request('GET','/orders',token)).data[0].paidKopecks,6000)
  assert.equal((await pool.query('SELECT FROM payments WHERE order_id=$1',[order.id])).rowCount,1)
})

test('скидка по сумме и промокоду рассчитывается для всего заказа', async () => {
  const {token} = await account()
  for (const [subtotal, currency, promoCode, discount] of [
    [500000, 'RUB', undefined, 0],
    [500001, 'RUB', undefined, 50000],
    [500009, 'RUB', 'SALE20', 100001],
    [500009, 'USD', undefined, 0],
    [12000, 'RUB', 'SALE20', 2400]
  ]) {
    const main = await product(2, Math.floor(subtotal / 2), currency)
    await quantity(token,main.id,2)
    if (subtotal % 2) {
      const extra = await product(1,1,currency)
      await quantity(token,extra.id,1)
    }
    const {status,data} = await placeOrder(token,{promoCode})
    assert.equal(status,201)
    assert.equal(data.promoCode,promoCode ?? null)
    assert.equal(data.discountKopecks,discount)
    assert.equal(data.totalKopecks,subtotal-discount)
    if (subtotal === 12000) {
      assert.equal((await request('POST','/orders/'+data.id+'/pay',token,{cardToken:'card_success'})).status,409)
      assert.equal((await pool.query('SELECT FROM payments WHERE order_id=$1',[data.id])).rowCount,0)
    }
  }
})

for (const [currency, minimum] of [['RUB',10000], ['USD',200], ['EUR',200]]) {
  test('минимальная сумма оплаты в ' + currency, async () => {
    const {token} = await account()
    async function checkout(price, count) {
      const item = await product(count, price, currency)
      await quantity(token,item.id,count)
      const result = await placeOrder(token)
      assert.equal(result.status,201)
      return result.data.id
    }
    const below = await checkout(minimum - 1, 1)
    const card = {cardToken:'card_success'}
    const paypal = {method:'paypal',approvalToken:'paypal_success'}
    for (const choice of [card,paypal]) {
      assert.equal((await request('POST','/orders/'+below+'/pay',token,choice)).status,409)
    }
    assert.equal((await request('GET','/orders',token)).data[0].status,'pending')
    assert.equal((await pool.query('SELECT FROM payments WHERE order_id=$1',[below])).rowCount,0)
    const exact = await checkout(minimum / 2, 2)
    const paid = await request('POST','/orders/'+exact+'/pay',token,currency === 'EUR' ? paypal : card)
    assert.equal(paid.status,200)
    assert.equal(paid.data.status,'paid')
  })
}
