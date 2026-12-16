import express, { ErrorRequestHandler } from "express";
import { Pool, PoolClient } from "pg";
import { HttpError, parseRegion, setupAuth } from "./auth";
import { transaction } from "./db";
import { checkOrderMinimum, collectPayment, parsePayment } from "./payments";
import { refundBalance, returnItems } from "./refunds";
import { formatMinorUnits, isCurrency } from "./money";

function integer(value: unknown, min = 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > 2147483647)
    throw new HttpError(400, "Integer outside allowed range");
  return value;
}

async function lockCart(db: PoolClient, userId: number) {
  await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
}

function managesOrders(role: string) {
  return role === "admin" || role === "manager";
}

async function lockOrder(db: PoolClient, id: number, scope: { owner: number } | { region: string | null }) {
  const byOwner = "owner" in scope;
  const { rows: [order] } = await db.query(
    `SELECT user_id,status,payment_method,currency,assembly_started,subtotal_kopecks,total_kopecks FROM orders
     WHERE id=$1 AND ${byOwner ? "user_id=$2" : "lower(delivery_region)=lower($2)"} FOR UPDATE`,
    [id,byOwner ? scope.owner : scope.region]);
  if (!order) throw new HttpError(404, "Order not found");
  return order;
}

export function createApp(pool: Pool) {
  const app = express();
  app.use(express.json({limit: "16kb"}));
  app.get("/products", async (_req, res) => {
    res.json((await pool.query("SELECT * FROM products ORDER BY id")).rows);
  });
  setupAuth(app, pool);
  app.post("/products", async (req, res) => {
    if (res.locals.user.role !== "admin") throw new HttpError(403, "Administrator required");
    const name = req.body?.name;
    if (typeof name !== "string" || !name.trim() || name.length > 256) throw new HttpError(400, "Invalid name");
    const { currency = "RUB" } = req.body;
    if (!isCurrency(currency)) throw new HttpError(400, "Unsupported currency");
    const { rows } = await pool.query("INSERT INTO products(name,price_kopecks,stock,currency) VALUES ($1,$2,$3,$4) RETURNING *",
      [name.trim(), integer(req.body.price_kopecks,0), integer(req.body.stock,0), currency]);
    res.status(201).json(rows[0]);
  });
  app.get("/cart", async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT p.id AS product_id,p.name,p.price_kopecks,p.currency,c.quantity FROM cart_items c
      JOIN products p ON p.id=c.product_id WHERE user_id=$1 ORDER BY p.id`, [res.locals.user.id]);
    res.json(rows);
  });
  app.put("/cart/items/:id", async (req, res) => {
    const id = integer(Number(req.params.id)), quantity = integer(req.body?.quantity);
    const user = res.locals.user.id;
    await transaction(pool, async db => {
      await lockCart(db, user);
      if (!(await db.query("SELECT id FROM products WHERE id=$1", [id])).rowCount) throw new HttpError(404, "Product not found");
      await db.query(`INSERT INTO cart_items(user_id,product_id,quantity) VALUES ($1,$2,$3)
        ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity`, [user,id,quantity]);
    });
    res.sendStatus(204);
  });
  app.delete("/cart/items/:id", async (req, res) => {
    const id = integer(Number(req.params.id)), user = res.locals.user.id;
    await transaction(pool, async db => {
      await lockCart(db, user);
      await db.query("DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2", [user,id]);
    });
    res.sendStatus(204);
  });
  app.post("/orders", async (req, res) => {
    const user = res.locals.user.id;
    const promoCode = req.body?.promo_code ?? null;
    const address = req.body?.delivery_address;
    const region = parseRegion(address?.region);
    const deliveryAddress = JSON.stringify({...address, region});
    if (deliveryAddress.includes("\\u0000")) throw new HttpError(400, "Invalid delivery address");
    if (promoCode !== null && promoCode !== "SALE20") throw new HttpError(400, "Unknown promo code");
    const order = await transaction(pool, async db => {
      await lockCart(db, user);
      const { rows } = await db.query(`
        SELECT p.id,p.stock,p.currency,p.price_kopecks,c.quantity FROM products p JOIN cart_items c ON p.id=c.product_id
        WHERE c.user_id=$1 ORDER BY p.id FOR UPDATE OF p`, [user]);
      if (!rows.length) throw new HttpError(409, "Cart is empty");
      const currency = rows[0].currency;
      if (rows.some(item => item.currency !== currency)) throw new HttpError(409, "An order must have a single currency");
      if (rows.some(item => item.quantity > item.stock)) throw new HttpError(409, "Insufficient stock");
      const subtotal = rows.reduce((sum, item) => sum + BigInt(item.price_kopecks) * BigInt(item.quantity), 0n);
      const volumePercent = currency === "RUB" && subtotal > 500_000n ? 10 : 0;
      const promoPercent = promoCode === "SALE20" ? 20 : 0;
      const percent = Math.min(50, Math.max(volumePercent, promoPercent));
      const discount = subtotal * BigInt(percent) / 100n;
      const { rows: [created] } = await db.query(`
        INSERT INTO orders(user_id,currency,promo_code,subtotal_kopecks,discount_kopecks,delivery_address)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [user,currency,promoCode,subtotal.toString(),discount.toString(),deliveryAddress]);
      await db.query(`INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity)
        SELECT $1,p.id,p.name,p.price_kopecks,c.quantity FROM cart_items c JOIN products p ON p.id=c.product_id
        WHERE c.user_id=$2`, [created.id,user]);
      await db.query(`UPDATE products p SET stock=p.stock-i.quantity FROM order_items i
        WHERE i.order_id=$1 AND p.id=i.product_id`, [created.id]);
      await db.query("DELETE FROM cart_items WHERE user_id=$1", [user]);
      return created;
    });
    res.status(201).json(order);
  });
  app.get("/orders", async (_req, res) => {
    const user = res.locals.user;
    const { rows } = await pool.query(`
      SELECT o.*, (SELECT coalesce(sum(p.amount_kopecks),0) FROM payments p WHERE p.order_id=o.id) AS paid_kopecks,
        json_agg(json_build_object('product_id',i.product_id,'name',i.name,
          'quantity',i.quantity,'price_kopecks',i.price_kopecks) ORDER BY i.product_id) AS items
      FROM orders o JOIN order_items i ON i.order_id=o.id
      WHERE CASE WHEN $2::boolean THEN lower(o.delivery_region)=lower($3) ELSE o.user_id=$1 END
      GROUP BY o.id ORDER BY o.id DESC`, [user.id,managesOrders(user.role),user.region]);
    res.json(rows);
  });
  app.get("/payments", async (_req, res) => {
    if (!["support","admin"].includes(res.locals.user.role)) throw new HttpError(403, "Payment access required");
    const { rows } = await pool.query(`
      SELECT p.order_id,p.payment_method,p.currency,p.amount_kopecks,
        CASE WHEN count(r.id)=0 THEN 'paid' WHEN sum(r.amount_kopecks)=p.amount_kopecks THEN 'refunded'
             ELSE 'partially_refunded' END AS status
      FROM payments p JOIN orders o ON o.id=p.order_id LEFT JOIN refunds r ON r.payment_id=p.id
      WHERE lower(o.delivery_region)=lower($1) GROUP BY p.id ORDER BY p.id DESC`, [res.locals.user.region]);
    res.json(rows);
  });
  app.post("/orders/:id/pay", async (req, res) => {
    const id = integer(Number(req.params.id));
    const payment = parsePayment(req.body);
    const requested = req.body.amount_kopecks;
    if (requested !== undefined && !(typeof requested === "number" && Number.isSafeInteger(requested) && requested > 0) &&
        !(typeof requested === "string" && /^[1-9]\d*$/.test(requested)))
      throw new HttpError(400, "Payment amount must be a positive integer in minor units");
    const result = await transaction(pool, async db => {
      const order = await lockOrder(db, id, {owner:res.locals.user.id});
      if (order.status !== "pending") throw new HttpError(409, "Order already finalized");
      const total = BigInt(order.total_kopecks);
      checkOrderMinimum(total, order.currency);
      const { rows: [balance] } = await db.query("SELECT coalesce(sum(amount_kopecks),0) AS paid FROM payments WHERE order_id=$1", [id]);
      const remaining = total - BigInt(balance.paid);
      const amount = requested === undefined ? remaining : BigInt(requested);
      if (amount > remaining) throw new HttpError(409, "Amount exceeds remaining balance");
      collectPayment(payment, amount, order.currency);
      const { rows: [record] } = await db.query(`INSERT INTO payments(order_id,payment_method,currency,amount_kopecks)
        VALUES ($1,$2,$3,$4) RETURNING id`, [id,payment.method,order.currency,amount.toString()]);
      const status = amount === remaining ? "paid" : "pending";
      await db.query("UPDATE orders SET status=$2, payment_method=$3 WHERE id=$1", [id,status,payment.method]);
      return {id,status,payment_method:payment.method,currency:order.currency,payment_id:record.id,
        paid_kopecks:(BigInt(balance.paid)+amount).toString(),remaining_kopecks:(remaining-amount).toString()};
    });
    res.json(result);
  });
  app.post("/orders/:id/start-assembly", async (req, res) => {
    if (res.locals.user.role !== "admin") throw new HttpError(403, "Administrator required");
    const id = integer(Number(req.params.id));
    await transaction(pool, async db => {
      const order = await lockOrder(db, id, {region:res.locals.user.region});
      if (order.status !== "paid" && order.status !== "pending")
        throw new HttpError(409, "Assembly cannot start for a finalized order");
      await db.query("UPDATE orders SET assembly_started=true WHERE id=$1", [id]);
    });
    res.json({id, assembly_started:true});
  });
  app.post("/orders/:id/deliver", async (req, res) => {
    if (res.locals.user.role !== "admin") throw new HttpError(403, "Administrator required");
    const id = integer(Number(req.params.id));
    await transaction(pool, async db => {
      const order = await lockOrder(db, id, {region:res.locals.user.region});
      if (order.status !== "paid") throw new HttpError(409, "Only paid orders can be delivered");
      await db.query("UPDATE orders SET status='delivered', assembly_started=true WHERE id=$1", [id]);
    });
    res.json({id, status:"delivered"});
  });
  app.post("/orders/:id/refunds", async (req, res) => {
    const user = res.locals.user;
    if (!managesOrders(user.role)) throw new HttpError(403,"Manager or administrator required");
    const id = integer(Number(req.params.id));
    const result = await transaction(pool, async db => {
      const order = await lockOrder(db,id,{region:user.region});
      if (order.status === "cancelled") throw new HttpError(409,"Order already cancelled");
      const items = req.body?.items;
      if (!Array.isArray(items) || !items.length) throw new HttpError(400,"Return items required");
      const requested = new Map<number,number>();
      for (const item of items) {
        const product = integer(item?.product_id);
        if (requested.has(product)) throw new HttpError(400,"Duplicate product");
        requested.set(product,integer(item?.quantity));
      }
      const reason = req.body.reason ?? null;
      if (reason !== null && (typeof reason !== "string" || !reason.trim() || reason.includes("\0")))
        throw new HttpError(400,"Invalid refund reason");
      return returnItems(db,id,requested,BigInt(order.total_kopecks),BigInt(order.subtotal_kopecks),reason);
    });
    res.status(201).json(result);
  });
  app.post("/orders/:id/cancel", async (req, res) => {
    const id = integer(Number(req.params.id));
    const user = res.locals.user;
    const refunds = await transaction(pool, async db => {
      const order = await lockOrder(db, id, managesOrders(user.role) ? {region:user.region} : {owner:user.id});
      if (user.role === "support" && order.payment_method)
        throw new HttpError(403, "Support cannot issue refunds");
      if (order.assembly_started || (order.status !== "pending" && order.status !== "paid"))
        throw new HttpError(409, "Order cannot be cancelled");
      const reason = req.body?.reason;
      if (typeof reason !== "string" || !reason.trim() || reason.includes("\0"))
        throw new HttpError(400, "A cancellation reason is required");
      const receipts = await refundBalance(db,id,null,reason,null);
      await db.query(`SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
        WHERE i.order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]);
      await db.query(`UPDATE products p SET stock=p.stock+i.quantity-coalesce((
        SELECT sum(r.quantity) FROM item_returns r WHERE r.order_id=i.order_id AND r.product_id=i.product_id
      ),0) FROM order_items i
        WHERE i.order_id=$1 AND p.id=i.product_id`, [id]);
      await db.query("UPDATE orders SET status='cancelled' WHERE id=$1", [id]);
      const message = "Заказ №" + id + " отменён. Причина: " + reason +
        receipts.map(r => " Возврат через " + r.provider + ": " + formatMinorUnits(BigInt(r.amount_kopecks)) + " " + r.currency).join("");
      // Local mailbox stands in for email delivery and commits with the cancellation.
      await db.query(`INSERT INTO cancellation_notifications(order_id,recipient,message)
        SELECT $1,email,$2 FROM users WHERE id=$3`, [id,message,order.user_id]);
      return receipts;
    });
    res.json({id, status:"cancelled", refunds, refund:refunds.length === 1 ? refunds[0] : null});
  });
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof HttpError ? error.status : error.status === 400 ? 400 : error.status === 413 ? 413 : 500;
    if (status === 500) console.error(error);
    res.status(status).json({error: error instanceof HttpError ? error.message : status === 500 ? "Internal server error" : "Invalid request body"});
  };
  app.use(errors);
  return app;
}
