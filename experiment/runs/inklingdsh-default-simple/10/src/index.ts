import dotenv from 'dotenv';
import express from 'express';
import { pool, initDb } from './db';
import { hashPassword, checkPassword, signToken, auth, adminOnly, AuthRequest } from './auth';
import { paypalCreateOrder, paypalCaptureOrder, paypalRefund } from './paypal';
import { sendEmail } from './notify';

dotenv.config();

const currencies = ['RUB', 'USD', 'EUR'];
// minimum order amount allowed to pay, in kopecks
const minPayByCurrency: Record<string, number> = { RUB: 10000, USD: 200, EUR: 200 };
// gross order amount that earns the 10% big-order discount, in kopecks
const bigOrderThreshold: Record<string, number> = { RUB: 500000, USD: 10000, EUR: 10000 }; // 5000 RUB = 100 USD = 100 EUR

const app = express();
app.use(express.json());

// --- auth ---

app.post('/auth/register', async (req, res) => {
  try {
    const { email, password, region } = req.body;
    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'email and password required' });
    }
    if (!region || typeof region !== 'string' || !region.trim()) {
      return res.status(400).json({ error: 'region required' });
    }
    const exists = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    if (exists.rowCount) return res.status(409).json({ error: 'email already taken' });
    const r = await pool.query(
      'INSERT INTO users(email, password_hash, role, region) VALUES ($1,$2,$3,$4) RETURNING id, email, role, region',
      [email, hashPassword(password), 'buyer', region.trim()]
    );
    const user = r.rows[0];
    res.status(201).json({ token: signToken(user), user });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const user = r.rows[0];
    if (!user || !checkPassword(password || '', user.password_hash)) {
      return res.status(401).json({ error: 'invalid credentials' });
    }
    res.json({ token: signToken(user), user: { id: user.id, email: user.email, role: user.role, region: user.region } });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

// --- products ---

app.get('/products', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, name, price_kopecks, stock, currency FROM products ORDER BY id');
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/products', auth, adminOnly, async (req, res) => {
  try {
    const { name, price_kopecks, stock, currency } = req.body;
    if (!name || typeof price_kopecks !== 'number' || !Number.isInteger(price_kopecks) || price_kopecks < 0) {
      return res.status(400).json({ error: 'name and price_kopecks (integer >= 0) required' });
    }
    const cur = currency ?? 'RUB';
    if (!currencies.includes(cur)) {
      return res.status(400).json({ error: 'currency must be RUB, USD or EUR' });
    }
    const r = await pool.query(
      'INSERT INTO products(name, price_kopecks, stock, currency) VALUES ($1,$2,$3,$4) RETURNING *',
      [name, price_kopecks, stock ?? 0, cur]
    );
    res.status(201).json(r.rows[0]);
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

// --- cart ---

app.get('/cart', auth, async (req: AuthRequest, res) => {
  try {
    const r = await pool.query(
      `SELECT ci.id, ci.qty, p.id AS product_id, p.name, p.price_kopecks, p.stock, p.currency
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1 ORDER BY ci.id`,
      [req.user!.id]
    );
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/cart', auth, async (req: AuthRequest, res) => {
  try {
    const { product_id, qty } = req.body;
    if (!product_id || !Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: 'product_id and qty (positive integer) required' });
    }
    const exists = await pool.query('SELECT id FROM products WHERE id=$1', [product_id]);
    if (!exists.rowCount) return res.status(404).json({ error: 'product not found' });
    const item = await pool.query('SELECT id, qty FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user!.id, product_id]);
    if (item.rowCount) {
      await pool.query('UPDATE cart_items SET qty = qty + $1 WHERE id=$2', [qty, item.rows[0].id]);
    } else {
      await pool.query('INSERT INTO cart_items(user_id, product_id, qty) VALUES ($1,$2,$3)', [req.user!.id, product_id, qty]);
    }
    res.status(201).json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.delete('/cart/:id', auth, async (req: AuthRequest, res) => {
  try {
    await pool.query('DELETE FROM cart_items WHERE id=$1 AND user_id=$2', [req.params.id, req.user!.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

// --- orders ---

app.post('/orders', auth, async (req: AuthRequest, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { promo_code, delivery_address } = req.body;
    if (!delivery_address || typeof delivery_address !== 'string' || !delivery_address.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'delivery_address required' });
    }
    const address = delivery_address.trim();
    const deliveryRegion = address.split(',')[0].trim() || address;
    const items = await client.query(
      `SELECT ci.qty, p.id AS product_id, p.price_kopecks, p.stock, p.currency
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1`,
      [req.user!.id]
    );
    if (!items.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'cart is empty' });
    }
    const cartCurrencies = new Set(items.rows.map((it) => it.currency));
    if (cartCurrencies.size > 1) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'cart mixes currencies, one currency per order' });
    }
    const currency = items.rows[0].currency;
    if (promo_code !== undefined && promo_code !== 'SALE20') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'invalid promo code' });
    }
    for (const it of items.rows) {
      if (it.stock < it.qty) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `not enough stock for product ${it.product_id}` });
      }
    }
    await client.query(
      `UPDATE products p SET stock = p.stock - ci.qty
       FROM cart_items ci WHERE p.id = ci.product_id AND ci.user_id = $1`,
      [req.user!.id]
    );
    const gross = items.rows.reduce((sum, it) => sum + it.price_kopecks * it.qty, 0);
    // discount: big-order 10% if gross > 5000 RUB (100 USD / 100 EUR); promo SALE20 20%; bigger wins; cap 50%
    let discountPct = 0;
    if (promo_code === 'SALE20') {
      discountPct = 0.2;
    } else if (gross > bigOrderThreshold[currency]) {
      discountPct = 0.1;
    }
    const discount = Math.min(Math.floor(gross * discountPct), Math.floor(gross * 0.5));
    const total = gross - discount;
    const order = await client.query(
      'INSERT INTO orders(user_id, status, total_kopecks, discount_kopecks, currency, delivery_address, delivery_region) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [req.user!.id, 'pending', total, discount, currency, address, deliveryRegion]
    );
    const orderId = order.rows[0].id;
    for (const it of items.rows) {
      await client.query(
        'INSERT INTO order_items(order_id, product_id, qty, price_kopecks) VALUES ($1,$2,$3,$4)',
        [orderId, it.product_id, it.qty, it.price_kopecks]
      );
    }
    await client.query('DELETE FROM cart_items WHERE user_id=$1', [req.user!.id]);
    await client.query('COMMIT');
    res.status(201).json(order.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'server error' });
  } finally {
    client.release();
  }
});

// payment gateway stub: accepts any card, always succeeds
function chargeCard(cardNumber: string, amountKopecks: number, currency: string = 'RUB') {
  return { payment_id: 'stub-' + Date.now(), status: 'succeeded', card_last4: cardNumber.slice(-4), amount_kopecks: amountKopecks, currency };
}

// refund stub: always succeeds
function refundCard(paymentId: string, amountKopecks: number, currency: string = 'RUB', reason: string = '') {
  return { refund_id: 'refund-' + Date.now(), status: 'succeeded', amount_kopecks: amountKopecks, currency, reason, payment_id: paymentId };
}

// distribute a refund across the successful payments, pro-rata by amount
function issueRefunds(payments: any[], amount: number, reason: string): any[] {
  const paidSum = payments.reduce((s, p) => s + Number(p.amount_kopecks), 0);
  const refunds: any[] = [];
  let allocated = 0;
  for (let i = 0; i < payments.length; i++) {
    const p = payments[i];
    const share = i === payments.length - 1 ? amount - allocated : Math.floor(amount * p.amount_kopecks / paidSum);
    if (share <= 0) continue;
    allocated += share;
    if (p.method === 'paypal') {
      refunds.push(paypalRefund(p.payment_id, share, p.currency, reason));
    } else {
      refunds.push(refundCard(p.payment_id, share, p.currency, reason));
    }
  }
  return refunds;
}

async function refundedAmount(client: any, orderId: number): Promise<number> {
  const r = await client.query('SELECT COALESCE(SUM(amount_kopecks), 0) AS s FROM refunds WHERE order_id=$1', [orderId]);
  return Number(r.rows[0].s);
}

async function refundedQtyByProduct(client: any, orderId: number): Promise<Record<number, number>> {
  const r = await client.query('SELECT items FROM refunds WHERE order_id=$1', [orderId]);
  const refunded: Record<number, number> = {};
  for (const row of r.rows) {
    const items = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
    for (const it of items) {
      refunded[it.product_id] = (refunded[it.product_id] ?? 0) + Number(it.qty);
    }
  }
  return refunded;
}

async function remainingItems(client: any, orderId: number) {
  const orderItems = await client.query('SELECT product_id, qty FROM order_items WHERE order_id=$1', [orderId]);
  const refundedQty = await refundedQtyByProduct(client, orderId);
  const remaining: any[] = [];
  for (const it of orderItems.rows) {
    const left = it.qty - (refundedQty[it.product_id] ?? 0);
    if (left > 0) remaining.push({ product_id: it.product_id, qty: left });
  }
  return remaining;
}

app.post('/orders/:id/pay', auth, async (req: AuthRequest, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { method, card_number, paypal_email, amount_kopecks } = req.body;
    if (method !== 'card' && method !== 'paypal') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: "method must be 'card' or 'paypal'" });
    }
    if (method === 'card' && !card_number) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'card_number required for card payment' });
    }
    if (method === 'paypal' && !paypal_email) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'paypal_email required for paypal payment' });
    }
    if (!Number.isInteger(amount_kopecks) || amount_kopecks <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'amount_kopecks (positive integer) required' });
    }
    const r = await client.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    const order = r.rows[0];
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'order not found' });
    }
    const role = req.user!.role;
    if (role === 'buyer' && order.user_id !== req.user!.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (role === 'admin' && order.delivery_region !== req.user!.region) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (role === 'manager' || role === 'support') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (order.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'order is not pending' });
    }

    const min = minPayByCurrency[order.currency] ?? 10000;
    if (order.total_kopecks < min) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `order amount below minimum payment (${(min / 100).toFixed(2)} ${order.currency})` });
    }

    // paid so far; overpayment is forbidden
    const paid = await client.query(
      "SELECT COALESCE(SUM(amount_kopecks), 0) AS paid_sum FROM payments WHERE order_id=$1 AND status='successful'",
      [order.id]
    );
    const remaining = order.total_kopecks - Number(paid.rows[0].paid_sum);
    if (remaining <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'order is already paid' });
    }
    if (amount_kopecks > remaining) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'overpayment not allowed' });
    }

    let payment;
    let paymentId: string;
    if (method === 'card') {
      payment = chargeCard(card_number, amount_kopecks, order.currency);
      paymentId = payment.payment_id;
    } else {
      // PayPal stub: own API flow (create -> capture), unlike the card gateway
      const created = paypalCreateOrder(paypal_email, amount_kopecks, order.currency);
      payment = paypalCaptureOrder(created);
      paymentId = payment.id;
    }

    const paymentRow = await client.query(
      'INSERT INTO payments(order_id, method, amount_kopecks, currency, status, payment_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [order.id, method, amount_kopecks, order.currency, 'successful', paymentId]
    );

    const paidSum = Number(paid.rows[0].paid_sum) + amount_kopecks;
    let orderStatus = order.status;
    if (paidSum >= order.total_kopecks) {
      await client.query("UPDATE orders SET status='paid' WHERE id=$1", [order.id]);
      orderStatus = 'paid';
    }
    await client.query('COMMIT');

    res.json({
      id: paymentRow.rows[0].id,
      order_id: order.id,
      order_status: orderStatus,
      method,
      amount_kopecks,
      status: 'successful',
      payment_id: paymentId,
      payment,
    });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'server error' });
  } finally {
    client.release();
  }
});

app.post('/orders/:id/deliver', auth, adminOnly, async (req: AuthRequest, res) => {
  try {
    const r = await pool.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    const order = r.rows[0];
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.delivery_region !== req.user!.region) return res.status(403).json({ error: 'forbidden' });
    if (order.status !== 'paid') return res.status(400).json({ error: 'only paid orders can be delivered' });
    await pool.query("UPDATE orders SET status='delivered' WHERE id=$1", [order.id]);
    res.json({ id: order.id, status: 'delivered' });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/orders/:id/refund', auth, async (req: AuthRequest, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { items, reason } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'items required (non-empty array)' });
    }
    const role = req.user!.role;
    if (role !== 'admin' && role !== 'manager') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    const r = await client.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    const order = r.rows[0];
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'order not found' });
    }
    if (order.delivery_region !== req.user!.region) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (order.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'cancelled orders cannot be refunded' });
    }

    const orderItems = await client.query('SELECT product_id, qty, price_kopecks FROM order_items WHERE order_id=$1', [order.id]);
    const orderedQty: Record<number, number> = {};
    const prices: Record<number, number> = {};
    let gross = 0;
    for (const it of orderItems.rows) {
      orderedQty[it.product_id] = (orderedQty[it.product_id] ?? 0) + it.qty;
      prices[it.product_id] = it.price_kopecks;
      gross += it.qty * it.price_kopecks;
    }
    if (gross === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'order is empty' });
    }
    const refundedQty = await refundedQtyByProduct(client, order.id);

    const requestedQty: Record<number, number> = {};
    for (const it of items) {
      const pid = it?.product_id;
      const qty = it?.qty;
      if (!Number.isInteger(pid) || !Number.isInteger(qty) || qty <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'items must have integer product_id and positive integer qty' });
      }
      requestedQty[pid] = (requestedQty[pid] ?? 0) + qty;
    }

    let returnedGross = 0;
    const refundItems: any[] = [];
    for (const [pidStr, qty] of Object.entries(requestedQty)) {
      const pid = Number(pidStr);
      if (!orderedQty[pid]) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `product ${pid} is not in this order` });
      }
      const available = orderedQty[pid] - (refundedQty[pid] ?? 0);
      if (qty > available) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `cannot refund more than available for product ${pid} (available ${available})` });
      }
      returnedGross += prices[pid] * qty;
      refundItems.push({ product_id: pid, qty });
    }

    // discount-aware refund: proportional to the returned gross
    const refundAmount = Math.floor(returnedGross * order.total_kopecks / gross);
    if (refundAmount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'refund amount is zero' });
    }

    const payments = await client.query("SELECT * FROM payments WHERE order_id=$1 AND status='successful' ORDER BY id", [order.id]);
    const paidSum = payments.rows.reduce((s, p) => s + Number(p.amount_kopecks), 0);
    const remaining = paidSum - await refundedAmount(client, order.id);
    if (refundAmount > remaining) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `refund amount exceeds remaining paid amount (${remaining})` });
    }

    const refunds = issueRefunds(payments.rows, refundAmount, reason ?? '');
    const refundRow = await client.query(
      'INSERT INTO refunds(order_id, amount_kopecks, currency, reason, items) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [order.id, refundAmount, order.currency, reason ?? null, JSON.stringify(refundItems)]
    );
    for (const it of refundItems) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id=$2', [it.qty, it.product_id]);
    }
    await client.query('COMMIT');

    res.status(201).json({
      id: refundRow.rows[0].id,
      order_id: order.id,
      amount_kopecks: refundAmount,
      currency: order.currency,
      reason: reason ?? null,
      items: refundItems,
      refunds,
    });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'server error' });
  } finally {
    client.release();
  }
});

app.post('/orders/:id/build-start', auth, async (req: AuthRequest, res) => {
  try {
    if (req.user!.role !== 'admin' && req.user!.role !== 'manager') {
      return res.status(403).json({ error: 'forbidden' });
    }
    const r = await pool.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    const order = r.rows[0];
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.delivery_region !== req.user!.region) return res.status(403).json({ error: 'forbidden' });
    if (order.status !== 'pending' && order.status !== 'paid') {
      return res.status(400).json({ error: 'build can only start for pending or paid orders' });
    }
    if (order.build_started_at) {
      return res.status(400).json({ error: 'build already started' });
    }
    await pool.query("UPDATE orders SET build_started_at=now() WHERE id=$1", [order.id]);
    res.json({ id: order.id, build_started_at: new Date().toISOString() });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.post('/orders/:id/cancel', auth, async (req: AuthRequest, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { reason } = req.body;
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'reason is required' });
    }
    const r = await client.query(
      'SELECT o.*, u.email AS buyer_email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id=$1',
      [req.params.id]
    );
    const order = r.rows[0];
    if (!order) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'order not found' });
    }
    const role = req.user!.role;
    if (role === 'buyer' && order.user_id !== req.user!.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (role === 'support') {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if ((role === 'admin' || role === 'manager') && order.delivery_region !== req.user!.region) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'forbidden' });
    }
    if (order.status === 'delivered') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'delivered orders cannot be cancelled' });
    }
    if (order.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'order is already cancelled' });
    }
    if (order.build_started_at) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'build has started, order cannot be cancelled' });
    }
    // return the remaining (not yet refunded) items to stock
    const remaining = await remainingItems(client, order.id);
    for (const it of remaining) {
      await client.query('UPDATE products SET stock = stock + $1 WHERE id=$2', [it.qty, it.product_id]);
    }
    // refund the remaining paid amount, distributed across successful payments
    const payments = await client.query("SELECT * FROM payments WHERE order_id=$1 AND status='successful' ORDER BY id", [order.id]);
    const paidSum = payments.rows.reduce((s, p) => s + Number(p.amount_kopecks), 0);
    const remainingToRefund = paidSum - await refundedAmount(client, order.id);
    const refunds: any[] = remainingToRefund > 0 ? issueRefunds(payments.rows, remainingToRefund, reason) : [];
    if (remainingToRefund > 0) {
      await client.query(
        'INSERT INTO refunds(order_id, amount_kopecks, currency, reason, items) VALUES ($1,$2,$3,$4,$5)',
        [order.id, remainingToRefund, order.currency, reason, JSON.stringify(remaining)]
      );
    }
    await client.query("UPDATE orders SET status='cancelled' WHERE id=$1", [order.id]);
    await client.query('COMMIT');

    // buyer notification stub (sent after commit)
    const notification = sendEmail(
      order.buyer_email,
      `Order #${order.id} cancelled`,
      refunds.length > 0 ? `Order #${order.id} was cancelled. ${refunds.length} payment(s) were refunded. Reason: ${reason}` : `Order #${order.id} was cancelled. Reason: ${reason}`
    );

    res.json({ id: order.id, status: 'cancelled', reason, refunds, notification });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'server error' });
  } finally {
    client.release();
  }
});

app.get('/orders', auth, async (req: AuthRequest, res) => {
  try {
    if (req.user!.role === 'buyer') {
      const r = await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC', [req.user!.id]);
      return res.json(r.rows);
    }
    // admin, manager, support: only orders of their region
    const r = await pool.query('SELECT * FROM orders WHERE delivery_region=$1 ORDER BY id DESC', [req.user!.region]);
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

app.get('/orders/:id', auth, async (req: AuthRequest, res) => {
  try {
    const r = await pool.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    const order = r.rows[0];
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (req.user!.role === 'buyer' && order.user_id !== req.user!.id) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (req.user!.role !== 'buyer' && order.delivery_region !== req.user!.region) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const items = await pool.query(
      `SELECT oi.qty, oi.price_kopecks, p.name
       FROM order_items oi JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id=$1`,
      [order.id]
    );
    const payments = await pool.query(
      'SELECT id, method, amount_kopecks, currency, status, payment_id, created_at FROM payments WHERE order_id=$1 ORDER BY id',
      [order.id]
    );
    const refunds = await pool.query(
      'SELECT id, amount_kopecks, currency, reason, items, created_at FROM refunds WHERE order_id=$1 ORDER BY id',
      [order.id]
    );
    res.json({ ...order, items: items.rows, payments: payments.rows, refunds: refunds.rows });
  } catch (e) {
    res.status(500).json({ error: 'server error' });
  }
});

// --- start ---

const port = process.env.PORT || 3000;

initDb()
  .then(() => {
    app.listen(port, () => console.log(`server on port ${port}`));
  })
  .catch((e) => {
    console.error('failed to init db', e);
    process.exit(1);
  });
