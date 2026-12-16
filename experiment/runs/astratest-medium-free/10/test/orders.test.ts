import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createApp } from "../src/app";
import { initialize } from "../src/db";

const schema = "test_" + randomUUID().replaceAll("-", "");
const config = {connectionString: process.env.DATABASE_URL};
const control = new Pool(config);
const pool = new Pool({...config, options: "-c search_path=" + schema});
const port = Number(process.env.PORT);
let server: Server;
let admin: string, alice: string, bob: string;

async function api(method: string, path: string, status: number, token?: string, body?: object) {
  const res = await fetch("http://127.0.0.1:" + port + path, {
    method, headers: {"content-type": "application/json", ...(token && {authorization:"Bearer " + token})},
    body: body && JSON.stringify(body)
  });
  const data = await res.text();
  assert.equal(res.status, status, method + " " + path + " " + data);
  return data && JSON.parse(data);
}
function checkout(status: number, token: string, body: object = {}) {
  return api("POST","/orders",status,token,{delivery_address:{region:"North",street:"Main 1"},...body});
}
async function account(email: string, region = "North") {
  const body = {email,password:"password123",role:"admin",region};
  assert.equal((await api("POST","/auth/register",201,undefined,body)).role,"customer");
  return (await api("POST","/auth/login",200,undefined,body)).token;
}
const product = (stock: number) => api("POST","/products",201,admin,{name:"Книга",price_kopecks:14999,stock});
const cart = (token: string, id: number, quantity: number) => api("PUT","/cart/items/"+id,204,token,{quantity});
const stock = async (id: number) => (await api("GET","/products",200)).find((p: any) => p.id===id).stock;

before(async () => {
  await control.query("CREATE SCHEMA " + schema);
  await initialize(pool);
  server = createApp(pool).listen(port,"127.0.0.1");
  await once(server,"listening");
  admin = await account("admin@example.org");
  await pool.query("UPDATE users SET role='admin' WHERE email='admin@example.org'");
  alice = await account("alice@example.org");
  bob = await account("bob@example.org");
});
after(async () => {
  if (server?.listening) await new Promise<void>((resolve,reject) => server.close(err => err ? reject(err) : resolve()));
  await pool.end();
  try { await control.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE"); }
  finally { await control.end(); }
});

test("checkout selects one discount and payments and refunds use the saved total", async () => {
  const owner = await account("discounts@example.org");
  for (const [price, quantity, currency, promo, expectedDiscount] of [
    [250000,2,"RUB",false,0],
    [250003,2,"RUB",false,50000],
    [250003,2,"RUB",true,100001],
    [600000,1,"USD",false,0],
    [250,1,"EUR",true,50],
    [12498,1,"RUB",true,2499],
  ] as const) {
    const item = await api("POST","/products",201,admin,{name:"Discount test",price_kopecks:price,stock:quantity,currency});
    await cart(owner,item.id,quantity);
    const order = await checkout(201,owner,promo ? {promo_code:"SALE20"} : {});
    const total = String(price * quantity - expectedDiscount);
    assert.equal(order.subtotal_kopecks,String(price * quantity));
    assert.equal(order.discount_kopecks,String(expectedDiscount));
    assert.equal(order.total_kopecks,total);
    assert.equal(order.promo_code,promo ? "SALE20" : null);
    const [listed] = await api("GET","/orders",200,owner);
    assert.equal(listed.total_kopecks,total);
    const path = "/orders/"+order.id;
    if (total === "9999") {
      await api("POST",path+"/pay",409,owner,{card_token:"test_success"});
      continue;
    }
    const payment = promo ? {payment_method:"paypal",approval_id:"paypal_approved"} : {card_token:"test_success"};
    await api("POST",path+"/pay",200,owner,payment);
    const payments = await api("GET","/payments",200,admin);
    assert.equal(payments.find((p: any) => p.order_id===order.id).amount_kopecks,total);
    const {refund} = await api("POST",path+"/cancel",200,owner,{reason:"Changed plans"});
    assert.equal(refund.amount_kopecks,total);
  }
});

test("installments reject concurrent overpayment and refund every successful charge", async () => {
  const owner = await account("installments@example.org");
  const item = await product(1);
  for (const finish of [false,true]) {
    await cart(owner,item.id,1);
    const order = await checkout(201,owner,{promo_code:"SALE20"});
    assert.equal(order.total_kopecks,"12000");
    const path = "/orders/"+order.id;
    const pay = path+"/pay";
    const card = {card_token:"test_success",amount_kopecks:5000};
    for (const invalid of [0,-5,1.5,null,"x"]) await api("POST",pay,400,owner,{...card,amount_kopecks:invalid});
    const first = await api("POST",pay,200,owner,card);
    assert.equal(first.status,"pending");
    assert.equal(first.remaining_kopecks,"7000");
    await api("POST",path+"/deliver",409,admin);
    await api("POST",pay,402,owner,{card_token:"test_decline",amount_kopecks:1});
    const attempts = await Promise.all([1,2].map(() => fetch("http://127.0.0.1:"+port+pay,{
      method:"POST",headers:{authorization:"Bearer "+owner,"content-type":"application/json"},body:JSON.stringify(card)
    })));
    assert.deepEqual(attempts.map(r => r.status).sort(),[200,409]);
    const paypal = {payment_method:"paypal",approval_id:"paypal_approved"};
    const last = await api("POST",pay,200,owner,finish ? paypal : {...paypal,amount_kopecks:"1"});
    assert.equal(last.status,finish ? "paid" : "pending");
    assert.equal(last.paid_kopecks,finish ? "12000" : "10001");
    const {refunds} = await api("POST",path+"/cancel",200,owner,{reason:"Changed plans"});
    assert.deepEqual(refunds.map((r: any) => [r.provider,r.amount_kopecks]),
      [["card","5000"],["card","5000"],["paypal",finish ? "2000" : "1"]]);
    assert.equal(new Set(refunds.map((r: any) => r.payment_id)).size,3);
    assert.equal(await stock(item.id),1);
    await api("POST",path+"/cancel",409,owner,{reason:"Retry"});
    await initialize(pool);
    const history = (await api("GET","/payments",200,admin)).filter((p: any) => p.order_id===order.id);
    assert.equal(history.length,3);
    assert.ok(history.every((p: any) => p.status==="refunded"));
  }
});

test("authentication, permissions and cart editing", async () => {
  await api("POST","/auth/register",409,undefined,{email:"ALICE@example.org",password:"password123",region:"North"});
  await api("POST","/auth/login",401,undefined,{email:"alice@example.org",password:"wrong-password"});
  await api("GET","/orders",401);
  await api("POST","/products",403,alice,{});
  const p = await product(5);
  assert.equal(p.currency,"RUB");
  await cart(alice,p.id,2);
  await cart(alice,p.id,1);
  assert.equal((await api("GET","/cart",200,alice))[0].quantity,1);
  assert.deepEqual(await api("GET","/cart",200,bob),[]);
  await api("PUT","/cart/items/"+p.id,400,alice,{quantity:-1});
  await api("DELETE","/cart/items/"+p.id,204,alice);
  await checkout(409,alice);
});

test("mixed currencies cannot be checked out and the cart and stock are preserved", async () => {
  const owner = await account("mixed@example.org");
  const body = {name:"Book", price_kopecks:975, stock:2};
  await api("POST","/products",400,admin,{...body,currency:"GBP"});
  const usd = await api("POST","/products",201,admin,{...body,currency:"USD"});
  const eur = await api("POST","/products",201,admin,{...body,currency:"EUR"});
  await cart(owner,usd.id,1);
  await cart(owner,eur.id,1);
  const before = await api("GET","/cart",200,owner);
  assert.deepEqual(before.map((item: any) => item.currency),["USD","EUR"]);
  await checkout(409,owner);
  assert.deepEqual(await api("GET","/cart",200,owner),before);
  assert.deepEqual(await api("GET","/orders",200,owner),[]);
  assert.equal(await stock(usd.id),2);
  assert.equal(await stock(eur.id),2);
});

test("both payment methods enforce the inclusive minimum for the order currency", async () => {
  const owner = await account("minimum@example.org");
  for (const [currency, minimum] of Object.entries({RUB:10000, USD:200, EUR:200})) {
    for (const payment of [{card_token:"test_success"}, {payment_method:"paypal",approval_id:"paypal_approved"}]) {
      for (const total of [minimum-1, minimum]) {
        const item = await api("POST","/products",201,admin,{name:"Book",price_kopecks:total,stock:1,currency});
        await cart(owner,item.id,1);
        const order = await checkout(201,owner);
        const path = "/orders/"+order.id;
        if (total === minimum) {
          assert.equal((await api("POST",path+"/pay",200,owner,payment)).status,"paid");
        } else {
          await api("POST",path+"/pay",409,owner,payment);
          const [detail] = await api("GET","/orders",200,owner);
          assert.equal(detail.status,"pending");
          assert.equal(detail.payment_method,null);
          assert.equal((await api("POST",path+"/cancel",200,owner,{reason:"Below minimum"})).refund,null);
        }
      }
    }
  }
});

test("each gateway charges and refunds in the currency captured at checkout", async () => {
  const owner = await account("currency@example.org");
  for (const currency of ["RUB","USD","EUR"]) {
    for (const payment of [{payment_method:"paypal",approval_id:"paypal_approved"}, {payment_method:"card",card_token:"test_success"}]) {
      const item = await api("POST","/products",201,admin,{name:"Book",price_kopecks:5725,stock:2,currency});
      await cart(owner,item.id,2);
      const order = await checkout(201,owner);
      assert.equal(order.currency,currency);
      await pool.query("UPDATE products SET currency=$1,price_kopecks=999 WHERE id=$2",
        [currency === "EUR" ? "USD" : "EUR",item.id]);
      const path = "/orders/"+order.id;
      const paid = await api("POST",path+"/pay",200,owner,payment);
      assert.equal(paid.currency,currency);
      const [detail] = await api("GET","/orders",200,owner);
      assert.equal(detail.currency,currency);
      assert.equal(detail.total_kopecks,"11450");
      const {refund} = await api("POST",path+"/cancel",200,owner,{reason:"Изменились планы"});
      assert.equal(refund.reason,"Изменились планы");
      assert.equal(refund.currency,currency);
      assert.equal(refund.amount_kopecks,"11450");
      assert.equal(refund.provider,payment.payment_method);
      const {rows:[notice]} = await pool.query("SELECT message FROM cancellation_notifications WHERE order_id=$1",[order.id]);
      assert.ok(notice.message.includes("114.50 "+currency));
      assert.ok(notice.message.includes(refund.reason));
    }
  }
});

test("checkout is atomic and payment finalizes only the owner's order", async () => {
  const a = await product(4), b = await product(1);
  await cart(alice,a.id,2);
  await cart(alice,b.id,2);
  await checkout(409,alice);
  assert.equal(await stock(a.id),4);
  assert.equal((await api("GET","/cart",200,alice)).length,2);
  await cart(alice,b.id,1);
  const order = await checkout(201,alice);
  const url = "/orders/"+order.id;
  assert.equal(order.status,"pending");
  assert.deepEqual(await api("GET","/cart",200,alice),[]);
  assert.equal(await stock(a.id),2);
  assert.equal(await stock(b.id),0);
  const [detail] = await api("GET","/orders",200,alice);
  assert.equal(detail.total_kopecks,"44997");
  assert.equal(detail.items.length,2);
  assert.deepEqual(await api("GET","/orders",200,bob),[]);
  assert.equal((await api("GET","/orders",200,admin))[0].id,order.id);
  const card = {card_token:"test_success"};
  await api("POST",url+"/deliver",409,admin);
  await api("POST",url+"/pay",404,bob,card);
  await api("POST",url+"/cancel",404,bob);
  await api("POST",url+"/pay",402,alice,{card_token:"test_decline"});
  await api("POST",url+"/pay",200,alice,card);
  assert.equal((await api("GET","/orders",200,alice))[0].payment_method,"card");
  await api("POST",url+"/pay",409,alice,card);
  await api("POST",url+"/deliver",403,alice);
  await api("POST",url+"/deliver",200,admin);
  await api("POST",url+"/cancel",409,alice);
  assert.equal((await api("GET","/orders",200,alice))[0].status,"delivered");
  assert.equal((await pool.query("SELECT FROM refunds WHERE order_id=$1",[order.id])).rowCount,0);
  assert.equal((await pool.query("SELECT FROM cancellation_notifications WHERE order_id=$1",[order.id])).rowCount,0);
  assert.equal(await stock(a.id),2);
});

test("owner chooses PayPal or card and can switch after a declined capture", async () => {
  const payer = await account("payer@example.org");
  const p = await product(2);
  const paypal = {payment_method:"paypal", approval_id:"paypal_approved"};
  const card = {payment_method:"card", card_token:"test_success"};
  for (const payment of [paypal, card]) {
    await cart(payer, p.id, 1);
    const order = await checkout(201,payer);
    const path = "/orders/"+order.id+"/pay";
    await api("POST",path,404,bob,paypal);
    await api("POST",path,400,payer,{payment_method:"other",card_token:"test_success"});
    await api("POST",path,400,payer,{payment_method:"paypal",card_token:"test_success"});
    await api("POST",path,402,payer,{...paypal,approval_id:"paypal_denied"});
    const [pending] = await api("GET","/orders",200,payer);
    assert.equal(pending.status,"pending");
    assert.equal(pending.payment_method,null);
    const paid = await api("POST",path,200,payer,payment);
    assert.equal(paid.status,"paid");
    assert.equal(paid.payment_method,payment.payment_method);
    assert.equal((await api("GET","/orders",200,payer))[0].payment_method,payment.payment_method);
    await api("POST",path,409,payer,payment === paypal ? card : paypal);
    const cancelPath = "/orders/"+order.id+"/cancel";
    await api("POST",cancelPath,404,bob);
    const attempts = await Promise.all([1,2].map(() => fetch("http://127.0.0.1:"+port+cancelPath,{
      method:"POST", headers:{authorization:"Bearer "+payer,"content-type":"application/json"},
      body:JSON.stringify({reason:"Duplicate order"})
    })));
    assert.deepEqual(attempts.map(r => r.status).sort(),[200,409]);
    const {refund} = await attempts.find(r => r.ok)!.json();
    assert.equal(refund.provider,payment.payment_method);
    assert.equal(refund.amount_kopecks,"14999");
    assert.ok(refund.provider_ref.startsWith(payment.payment_method+"-refund-"));
    assert.deepEqual((await pool.query("SELECT * FROM refunds WHERE order_id=$1",[order.id])).rows,[refund]);
    assert.deepEqual((await pool.query("SELECT recipient FROM cancellation_notifications WHERE order_id=$1",[order.id])).rows,
      [{recipient:"payer@example.org"}]);
    assert.equal(await stock(p.id),2);
    await api("POST","/orders/"+order.id+"/deliver",409,admin);
  }
});

test("concurrent checkout cannot oversell and cancellation restores stock once", async () => {
  const p = await product(1);
  await Promise.all([cart(alice,p.id,1),cart(bob,p.id,1)]);
  const responses = await Promise.all([alice,bob].map(token => fetch("http://127.0.0.1:"+port+"/orders",{
    method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({delivery_address:{region:"North"}})
  })));
  assert.deepEqual(responses.map(r => r.status).sort(),[201,409]);
  const index = responses.findIndex(r => r.status===201);
  const owner = [alice,bob][index];
  const id = (await responses[index].json()).id;
  assert.equal(await stock(p.id),0);
  assert.equal((await api("POST","/orders/"+id+"/cancel",200,owner,{reason:"Ordered by mistake"})).refund,null);
  assert.equal((await pool.query("SELECT FROM refunds WHERE order_id=$1",[id])).rowCount,0);
  assert.equal((await pool.query("SELECT FROM cancellation_notifications WHERE order_id=$1",[id])).rowCount,1);
  await api("POST","/orders/"+id+"/cancel",409,owner);
  await api("POST","/orders/"+id+"/pay",409,owner,{card_token:"test_success"});
  assert.equal(await stock(p.id),1);
  assert.equal((await api("GET","/orders",200,owner))[0].status,"cancelled");
});

test("staff order visibility, payment access and cancellation authority", async () => {
  const buyer = await account("buyer.roles@example.org");
  const manager = await account("manager.roles@example.org");
  const support = await account("support.roles@example.org");
  await pool.query("UPDATE users SET role=$1 WHERE email=$2",["manager","manager.roles@example.org"]);
  await pool.query("UPDATE users SET role=$1 WHERE email=$2",["support","support.roles@example.org"]);
  const item = await product(3);
  const payment = {card_token:"test_success"};
  async function orderFor(token: string) {
    await cart(token,item.id,1);
    return checkout(201,token);
  }
  const first = await orderFor(buyer);
  const second = await orderFor(support);
  const pending = await orderFor(buyer);
  await api("POST","/orders/"+first.id+"/pay",200,buyer,payment);
  await api("POST","/orders/"+second.id+"/pay",200,support,payment);
  const ids = async (token: string) => (await api("GET","/orders",200,token)).map((o: any) => o.id);
  assert.deepEqual(await ids(buyer),[pending.id,first.id]);
  assert.deepEqual(await ids(manager),await ids(admin));
  assert.ok((await ids(manager)).includes(second.id));
  assert.deepEqual(await ids(support),[second.id]);
  await api("GET","/payments",401);
  await api("GET","/payments",403,buyer);
  await api("GET","/payments",403,manager);
  const payments = await api("GET","/payments",200,support);
  assert.deepEqual(payments.find((p: any) => p.order_id===first.id),{
    order_id:first.id,payment_method:"card",currency:"RUB",amount_kopecks:"14999",status:"paid"
  });
  assert.ok(!payments.some((p: any) => p.order_id===pending.id));
  const path = "/orders/"+first.id+"/cancel";
  await api("POST",path,400,manager);
  await api("POST",path,404,support);
  await api("POST","/orders/"+second.id+"/cancel",403,support);
  assert.equal(await stock(item.id),0);
  const result = await api("POST",path,200,admin,{reason:"Товар повреждён"});
  assert.equal(result.refund.reason,"Товар повреждён");
  assert.equal(result.refund.order_id,first.id);
  assert.equal((await api("GET","/payments",200,support)).find((p: any) => p.order_id===first.id).status,"refunded");
  assert.equal((await pool.query("SELECT recipient FROM cancellation_notifications WHERE order_id=$1",[first.id])).rows[0].recipient,
    "buyer.roles@example.org");
  assert.equal((await api("POST","/orders/"+pending.id+"/cancel",200,admin,{reason:"Нет на складе"})).refund,null);
  const {rows:[notice]} = await pool.query("SELECT message FROM cancellation_notifications WHERE order_id=$1",[pending.id]);
  assert.ok(notice.message.includes("Нет на складе"));
  await api("POST","/orders/"+second.id+"/deliver",200,admin);
  await api("POST","/orders/"+second.id+"/cancel",409,admin);
  assert.equal(await stock(item.id),2);
});

test("staff access follows the delivery address while buyers see their own orders across regions", async () => {
  const buyer = await account("regional.buyer@example.org","South");
  const manager = await account("regional.manager@example.org","South");
  const support = await account("regional.support@example.org","South");
  await pool.query("UPDATE users SET role='manager' WHERE email='regional.manager@example.org'");
  await pool.query("UPDATE users SET role='support' WHERE email='regional.support@example.org'");
  const item = await product(2);
  await cart(buyer,item.id,1);
  await api("POST","/orders",400,buyer,{delivery_region:"North"});
  const north = await checkout(201,buyer);
  await cart(buyer,item.id,1);
  const address = {region:"South",street:"Park 7"};
  const south = await checkout(201,buyer,{delivery_address:address,delivery_region:"North"});
  assert.equal(south.delivery_region,"South");
  assert.deepEqual(south.delivery_address,address);
  for (const order of [north,south])
    await api("POST","/orders/"+order.id+"/pay",200,buyer,{card_token:"test_success"});
  const ids = async (token: string) => (await api("GET","/orders",200,token)).map((o: any) => o.id);
  assert.deepEqual(await ids(buyer),[south.id,north.id]);
  assert.deepEqual(await ids(manager),[south.id]);
  assert.ok(!(await ids(admin)).includes(south.id));
  assert.ok((await ids(admin)).includes(north.id));
  const history = await api("GET","/payments",200,support);
  assert.deepEqual(history.map((p: any) => p.order_id),[south.id]);
  const reason = {reason:"Региональная отмена"};
  await api("POST","/orders/"+south.id+"/cancel",404,admin,reason);
  await api("POST","/orders/"+north.id+"/cancel",404,manager,reason);
  await api("POST","/orders/"+south.id+"/cancel",200,manager,reason);
  await api("POST","/orders/"+north.id+"/cancel",200,admin,reason);
  assert.equal((await api("GET","/payments",200,support))[0].status,"refunded");
});

test("item returns allocate the saved discount and refund only available payment balances", async () => {
  const owner = await account("returns@example.org");
  const manager = await account("returns.manager@example.org");
  await pool.query("UPDATE users SET role='manager' WHERE email='returns.manager@example.org'");
  const item = await product(3);
  await cart(owner,item.id,3);
  const order = await checkout(201,owner,{promo_code:"SALE20"});
  const path = "/orders/"+order.id;
  const selection = {items:[{product_id:item.id,quantity:1}],reason:"Повреждение"};
  await api("POST",path+"/pay",200,owner,{card_token:"test_success",amount_kopecks:5000});
  await api("POST",path+"/refunds",409,manager,selection);
  assert.equal(await stock(item.id),0);
  await api("POST",path+"/pay",200,owner,{payment_method:"paypal",approval_id:"paypal_approved"});
  await api("POST",path+"/refunds",403,owner,selection);
  await pool.query("UPDATE users SET region='South' WHERE email='returns.manager@example.org'");
  await api("POST",path+"/refunds",404,manager,selection);
  await pool.query("UPDATE users SET region='North' WHERE email='returns.manager@example.org'");
  const first = await api("POST",path+"/refunds",201,manager,selection);
  assert.equal(first.amount_kopecks,"12000");
  assert.deepEqual(first.refunds.map((r: any) => [r.provider,r.amount_kopecks]),[["card","5000"],["paypal","7000"]]);
  const payments = (await api("GET","/payments",200,admin)).filter((p: any) => p.order_id===order.id);
  assert.deepEqual(payments.map((p: any) => p.status),["partially_refunded","refunded"]);
  const second = await api("POST",path+"/refunds",201,admin,selection);
  assert.equal(second.amount_kopecks,"11999");
  assert.equal((await api("GET","/orders",200,owner))[0].status,"paid");
  await api("POST",path+"/refunds",409,admin,{items:[{product_id:item.id,quantity:2}]});
  assert.equal(await stock(item.id),2);
  const cancelled = await api("POST",path+"/cancel",200,owner,{reason:"Отказ от остатка"});
  assert.deepEqual(cancelled.refunds.map((r: any) => r.amount_kopecks),["11999"]);
  assert.equal(await stock(item.id),3);
  await initialize(pool);
  await api("POST",path+"/refunds",409,admin,selection);
});

test("starting assembly blocks cancellation for both pending and paid orders", async () => {
  const owner = await account("assembly@example.org");
  const item = await product(2);
  for (const paid of [false,true]) {
    await cart(owner,item.id,1);
    const order = await checkout(201,owner);
    assert.equal(order.assembly_started,false);
    const path = "/orders/"+order.id;
    if (paid) await api("POST",path+"/pay",200,owner,{card_token:"test_success"});
    for (const body of [undefined, {reason:"  "}, {reason:42}])
      await api("POST",path+"/cancel",400,owner,body);
    await api("POST",path+"/start-assembly",403,owner);
    await api("POST",path+"/start-assembly",200,admin);
    for (const actor of [owner,admin])
      await api("POST",path+"/cancel",409,actor,{reason:"Duplicate"});
    const [detail] = await api("GET","/orders",200,owner);
    assert.equal(detail.assembly_started,true);
    assert.equal(detail.status,paid ? "paid" : "pending");
    assert.equal((await pool.query("SELECT FROM refunds WHERE order_id=$1",[order.id])).rowCount,0);
    assert.equal((await pool.query("SELECT FROM cancellation_notifications WHERE order_id=$1",[order.id])).rowCount,0);
  }
  assert.equal(await stock(item.id),0);
});
