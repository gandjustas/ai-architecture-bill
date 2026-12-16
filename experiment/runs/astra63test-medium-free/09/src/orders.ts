import { Pool, PoolClient } from 'pg';
import { ApiError, transaction } from './db';
import { Payment, refund } from './payments';
import { Currency, displayAmount, Money } from './money';
import { DeliveryAddress, orderScope, permissions, scopeParams, User } from './access';
import { calculatePrice } from './pricing';

type Item = { productId: number; name: string; priceKopecks: number; currency: Currency; quantity: number; stock: number };

export async function lockCart(db: PoolClient, userId: number) {
  // An empty cart has no rows to lock. Serialize all writes on the owner's row.
  await db.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [userId]);
}

export async function cart(db: Pool | PoolClient, userId: number, lock = false) {
  const { rows } = await db.query<Item>(
    `SELECT p.id AS "productId", name, price_kopecks AS "priceKopecks", currency, quantity, stock::float8 AS stock
     FROM products p JOIN cart_items c ON p.id=c.product_id
     WHERE user_id=$1 ORDER BY p.id ${lock ? 'FOR UPDATE OF p' : ''}`, [userId]);
  const currency = rows[0]?.currency ?? null;
  if (rows.some(item => item.currency !== currency)) {
    return { items: rows, currency: null, totalKopecks: null };
  }
  const totalKopecks = rows.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0);
  if (!Number.isSafeInteger(totalKopecks)) throw new ApiError(409, 'Слишком большая сумма корзины');
  return { items: rows, currency, totalKopecks };
}

type PaymentInfo = {
  paymentId: number;
  paymentMethod: Payment['method'];
  amountKopecks: number;
  currency: Currency;
  status: 'paid' | 'refunded';
};

export async function orders(db: Pool | PoolClient, user: User, id?: number) {
  const { rows } = await db.query(
    `SELECT o.id, o.user_id AS "userId", status, o.currency, total_kopecks AS "totalKopecks",
            delivery_address AS "deliveryAddress", delivery_region AS "deliveryRegion",
            discount_kopecks AS "discountKopecks", promo_code AS "promoCode",
            o.created_at AS "createdAt",
            assembly_started AS "assemblyStarted", cancellation_reason AS "cancellationReason",
            ARRAY(SELECT json_build_object('paymentId',p.id,'paymentMethod',p.method,
                     'amountKopecks',p.amount_kopecks,'currency',o.currency,
                     'status',CASE WHEN r.payment_id IS NULL THEN 'paid' ELSE 'refunded' END)
                  FROM payments p LEFT JOIN refunds r ON r.payment_id=p.id
                  WHERE p.order_id=o.id ORDER BY p.id) AS payments,
            ARRAY(SELECT json_build_object('paymentId',p.id,'provider',r.provider,'reference',r.provider_ref,
                     'reason',o.cancellation_reason,'amountKopecks',r.amount_kopecks,
                     'currency',o.currency,'createdAt',r.created_at)
                  FROM payments p JOIN refunds r ON r.payment_id=p.id
                  WHERE p.order_id=o.id ORDER BY p.id) AS refunds,
            json_agg(json_build_object('productId',product_id,'name',name,
                     'priceKopecks',price_kopecks,'currency',o.currency,'quantity',quantity) ORDER BY product_id) AS items
     FROM orders o JOIN order_items ON o.id=order_id
     WHERE ${orderScope} AND ($4::int IS NULL OR o.id=$4)
     GROUP BY o.id ORDER BY o.id DESC`, [...scopeParams(user), id ?? null]);
  if (id && !rows.length) throw new ApiError(404, 'Заказ не найден');
  // pg returns bigint as text. The schema limits totals to safe JS integers.
  for (const row of rows) {
    row.totalKopecks = Number(row.totalKopecks);
    row.discountKopecks = Number(row.discountKopecks);
    row.subtotalKopecks = row.totalKopecks + row.discountKopecks;
    const payments: PaymentInfo[] = row.payments;
    row.paidKopecks = payments.reduce((sum, p) => p.status === 'paid' ? sum + p.amountKopecks : sum, 0);
    row.remainingKopecks = row.status === 'cancelled' ? 0 : row.totalKopecks - row.paidKopecks;
    // Preserve the original response fields for single-payment orders.
    row.paymentMethod = payments.length === 1 ? payments[0].paymentMethod : null;
    row.refund = row.refunds.length === 1 ? row.refunds[0] : null;
  }
  return id ? rows[0] : rows;
}

export function checkout(pool: Pool, user: User, address: DeliveryAddress, promoCode?: string) {
  if (permissions[user.role].orders !== 'own' && user.region !== address.region) {
    throw new ApiError(403, 'Для сотрудника доступна доставка только в свой регион');
  }
  return transaction(pool, async db => {
    await lockCart(db, user.id);
    const { items, totalKopecks: subtotal, currency } = await cart(db, user.id, true);
    if (!items.length) throw new ApiError(409, 'Корзина пуста');
    if (!currency || subtotal === null) throw new ApiError(409, 'Все товары в заказе должны быть в одной валюте');
    if (items.some(item => item.quantity > item.stock)) throw new ApiError(409, 'Недостаточно товара');
    const price = calculatePrice({ minor: subtotal, currency }, promoCode);
    const { rows: [order] } = await db.query(
      `INSERT INTO orders(user_id,total_kopecks,currency,discount_kopecks,promo_code,delivery_address)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [user.id, price.totalKopecks, currency, price.discountKopecks, promoCode ?? null, address]);
    await db.query(
      `INSERT INTO order_items(order_id,product_id,name,price_kopecks,quantity)
       SELECT $1,product_id,name,price_kopecks,quantity FROM cart_items
       JOIN products ON products.id=product_id WHERE user_id=$2`, [order.id, user.id]);
    await adjustStock(db, order.id, -1);
    await db.query('DELETE FROM cart_items WHERE user_id=$1', [user.id]);
    return orders(db, user, order.id);
  });
}

async function adjustStock(db: PoolClient, id: number, direction: 1 | -1) {
  if (direction === 1) {
    // Lock in the same order as checkout to avoid deadlocks on overlapping orders.
    await db.query(`SELECT p.id FROM products p JOIN order_items i ON i.product_id=p.id
                    WHERE order_id=$1 ORDER BY p.id FOR UPDATE OF p`, [id]);
  }
  await db.query(`UPDATE products p SET stock=stock + $2::int * i.quantity
                  FROM order_items i WHERE i.product_id=p.id AND i.order_id=$1`, [id, direction]);
}

type LockedOrder = {
  id: number;
  assembly_started: boolean;
  status: 'pending' | 'paid' | 'delivered' | 'cancelled';
  total_kopecks: string;
  currency: Currency;
};

async function lockOrder(db: PoolClient, id: number, user: User, ownerOnly = false) {
  const { rows: [order] } = await db.query<LockedOrder>(
    `SELECT o.* FROM orders o WHERE ${orderScope} AND o.id=$4 FOR UPDATE`,
    [...scopeParams(user, ownerOnly), id]);
  if (!order) throw new ApiError(404, 'Заказ не найден');
  return order;
}

function requireBeforeAssembly(order: LockedOrder) {
  if (order.status !== 'pending' && order.status !== 'paid') {
    throw new ApiError(409, 'Заказ уже доставлен или отменён');
  }
  if (order.assembly_started) throw new ApiError(409, 'Сборка заказа уже началась');
}

export function startAssembly(pool: Pool, user: User, id: number) {
  if (user.role !== 'admin') throw new ApiError(403, 'Требуются права администратора');
  return transaction(pool, async db => {
    const order = await lockOrder(db, id, user);
    requireBeforeAssembly(order);
    await db.query('UPDATE orders SET assembly_started=true WHERE id=$1', [id]);
    return orders(db, user, id);
  });
}

function orderAmount(order: LockedOrder): Money {
  return { minor: Number(order.total_kopecks), currency: order.currency };
}

const minimumPayment: Record<Currency, number> = { RUB: 10_000, USD: 200, EUR: 200 };

function checkPaymentMinimum({ minor, currency }: Money) {
  const minimum = minimumPayment[currency];
  if (minor < minimum) {
    throw new ApiError(409, 'Минимальная сумма оплаты — ' + displayAmount({ minor: minimum, currency }));
  }
}

export function payOrder(pool: Pool, user: User, id: number, payment: Payment) {
  return transaction(pool, async db => {
    const order = await lockOrder(db, id, user, true);
    if (order.status !== 'pending') throw new ApiError(409, 'Заказ не ожидает оплаты');
    const total = orderAmount(order);
    checkPaymentMinimum(total);
    // Read the balance after acquiring the order lock, including concurrent commits.
    const { rows: [balance] } = await db.query(
      'SELECT coalesce(sum(amount_kopecks),0) AS paid FROM payments WHERE order_id=$1', [id]);
    const remaining = total.minor - Number(balance.paid);
    const minor = payment.amountKopecks ?? remaining;
    if (minor <= 0 || minor > remaining) throw new ApiError(409, 'Сумма платежа превышает остаток заказа');

    // A rejected charge rolls back the insert. Only successful payments are committed.
    const { rows: [charge] } = await db.query(
      'INSERT INTO payments(order_id,method,amount_kopecks) VALUES ($1,$2,$3) RETURNING id',
      [id, payment.method, minor]);
    const accepted = await payment.pay(charge.id, { minor, currency: total.currency });
    if (!accepted) throw new ApiError(402, 'Платёж отклонён');
    if (minor === remaining) await db.query("UPDATE orders SET status='paid' WHERE id=$1", [id]);
    return orders(db, user, id);
  });
}

async function cancelOrder(db: PoolClient, order: LockedOrder, user: User, reason: string) {
  requireBeforeAssembly(order);
  let message = `Заказ №${order.id} отменён.`;
  const { rows: payments } = await db.query<{ id: number; method: Payment['method']; amount_kopecks: string }>(
    'SELECT id,method,amount_kopecks FROM payments WHERE order_id=$1 ORDER BY id', [order.id]);
  if (payments.length) {
    if (!permissions[user.role].refund) throw new ApiError(403, 'Возврат недоступен для этой роли');
    let refunded = 0;
    for (const payment of payments) {
      const amount = { minor: Number(payment.amount_kopecks), currency: order.currency };
      const reference = await refund(payment.method, payment.id, amount, reason);
      await db.query(
        `INSERT INTO refunds(payment_id,provider,provider_ref,amount_kopecks) VALUES ($1,$2,$3,$4)`,
        [payment.id, payment.method, reference, amount.minor]);
      refunded += amount.minor;
    }
    message += ` Сумма возврата — ${displayAmount({ minor: refunded, currency: order.currency })}.`;
  }
  await adjustStock(db, order.id, 1);
  message += ` Причина отмены — ${reason}`;
  // Local notification stub. The buyer's inbox sees the message only after commit.
  await db.query('INSERT INTO cancellation_notifications(order_id,message) VALUES ($1,$2)', [order.id, message]);
}

export function changeStatus(pool: Pool, user: User, id: number,
  action: { status: 'cancelled'; reason: string } | { status: 'delivered' }) {
  return transaction(pool, async db => {
    const delivery = action.status === 'delivered';
    if (delivery && user.role !== 'admin') throw new ApiError(403, 'Требуются права администратора');
    const order = await lockOrder(db, id, user);
    if (action.status === 'delivered') {
      if (order.status !== 'paid') throw new ApiError(409, 'Доставить можно только оплаченный заказ');
    } else {
      await cancelOrder(db, order, user, action.reason);
    }
    await db.query('UPDATE orders SET status=$1, cancellation_reason=$2 WHERE id=$3',
      [action.status, action.status === 'cancelled' ? action.reason : null, id]);
    return orders(db, user, id);
  });
}
