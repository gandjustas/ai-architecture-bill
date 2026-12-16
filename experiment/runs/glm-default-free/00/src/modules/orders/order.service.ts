import { pool, withTransaction } from '../../db/pool';
import { HttpError } from '../../lib/errors';
import { CardInput, charge, GatewayResult } from '../payments/payment.service';

export type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

export interface OrderRecord {
  id: number;
  user_id: number;
  status: OrderStatus;
  total_kopecks: string;
  created_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
}

export interface OrderItemRecord {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  unit_price_kopecks: string;
  quantity: number;
}

export interface OrderItemDto {
  productId: number;
  name: string;
  unitPriceKopecks: number;
  quantity: number;
  totalKopecks: number;
}

export interface OrderDto {
  id: number;
  userId: number;
  status: OrderStatus;
  totalKopecks: number;
  createdAt: Date;
  paidAt: Date | null;
  cancelledAt: Date | null;
  items: OrderItemDto[];
}

export interface OrderPaymentResult {
  order: OrderDto;
  payment: {
    id: number;
    orderId: number;
    amountKopecks: number;
    status: 'succeeded' | 'failed';
    cardLast4: string;
    transactionId: string;
    message: string;
    createdAt: Date;
  };
}

function toOrderDto(order: OrderRecord, items: OrderItemRecord[]): OrderDto {
  return {
    id: order.id,
    userId: order.user_id,
    status: order.status,
    totalKopecks: Number(order.total_kopecks),
    createdAt: order.created_at,
    paidAt: order.paid_at,
    cancelledAt: order.cancelled_at,
    items: items.map((item) => ({
      productId: item.product_id,
      name: item.product_name,
      unitPriceKopecks: Number(item.unit_price_kopecks),
      quantity: item.quantity,
      totalKopecks: Number(item.unit_price_kopecks) * item.quantity,
    })),
  };
}

async function loadOrder(orderId: number): Promise<OrderDto> {
  const { rows: orderRows } = await pool.query<OrderRecord>(
    'SELECT * FROM orders WHERE id = $1',
    [orderId],
  );
  const order = orderRows[0];
  if (!order) throw new HttpError(404, 'Заказ не найден');
  const { rows: itemRows } = await pool.query<OrderItemRecord>(
    'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
    [orderId],
  );
  return toOrderDto(order, itemRows);
}

/** Оформление заказа из корзины: списание остатков и очистка корзины атомарно. */
export async function checkout(userId: number): Promise<OrderDto> {
  const orderId = await withTransaction(async (client) => {
    // Блокируем строки товаров, участвующих в корзине, чтобы параллельные
    // заказы не списали один и тот же остаток.
    const { rows: cartRows } = await client.query<{
      product_id: number;
      quantity: number;
      name: string;
      price_kopecks: string;
      stock: number;
    }>(
      `SELECT ci.product_id, ci.quantity, p.name, p.price_kopecks, p.stock
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY ci.product_id
       FOR UPDATE OF p`,
      [userId],
    );

    if (cartRows.length === 0) {
      throw new HttpError(400, 'Корзина пуста');
    }

    const shortages = cartRows.filter((row) => row.quantity > row.stock);
    if (shortages.length > 0) {
      throw new HttpError(409, 'Недостаточно товара на складе', {
        items: shortages.map((row) => ({
          productId: row.product_id,
          name: row.name,
          requested: row.quantity,
          available: row.stock,
        })),
      });
    }

    const totalKopecks = cartRows.reduce(
      (sum, row) => sum + Number(row.price_kopecks) * row.quantity,
      0,
    );

    const { rows: orderRows } = await client.query<OrderRecord>(
      `INSERT INTO orders (user_id, total_kopecks) VALUES ($1, $2) RETURNING *`,
      [userId, totalKopecks],
    );
    const order = orderRows[0];

    for (const item of cartRows) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.product_id, item.name, item.price_kopecks, item.quantity],
      );
      await client.query('UPDATE products SET stock = stock - $1 WHERE id = $2', [
        item.quantity,
        item.product_id,
      ]);
    }

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    return order.id;
  });
  // Заказ читаем уже после фиксации транзакции: loadOrder использует общий пул,
  // которому незакоммиченные данные этого соединения не видны.
  return loadOrder(orderId);
}

/**
 * Оплата через шлюз-заглушку. Строка заказа блокируется FOR UPDATE на время
 * вызова заглушки, чтобы параллельная отмена не «перехватила» статус между
 * проведением платежа и записью результата.
 */
export async function payOrder(
  orderId: number,
  actor: { id: number; role: 'customer' | 'admin' },
  card: CardInput,
): Promise<OrderPaymentResult> {
  const { payment } = await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (actor.role !== 'admin' && order.user_id !== actor.id) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status !== 'pending_payment') {
      throw new HttpError(409, `Заказ уже в статусе "${order.status}", оплата невозможна`);
    }

    const gatewayResult: GatewayResult = charge(Number(order.total_kopecks), card);

    const { rows: paymentRows } = await client.query<{
      id: number;
      order_id: number;
      amount_kopecks: string;
      status: 'succeeded' | 'failed';
      card_last4: string;
      transaction_id: string;
      message: string;
      created_at: Date;
    }>(
      `INSERT INTO payments (order_id, amount_kopecks, status, card_last4, transaction_id, message)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        orderId,
        order.total_kopecks,
        gatewayResult.status,
        card.number.replace(/\D/g, '').slice(-4),
        gatewayResult.transactionId,
        gatewayResult.message,
      ],
    );
    const payment = paymentRows[0];

    if (gatewayResult.status === 'succeeded') {
      await client.query(
        `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`,
        [orderId],
      );
    }

    return {
      payment: {
        id: payment.id,
        orderId: payment.order_id,
        amountKopecks: Number(payment.amount_kopecks),
        status: payment.status,
        cardLast4: payment.card_last4,
        transactionId: payment.transaction_id,
        message: payment.message,
        createdAt: payment.created_at,
      },
    };
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return { order: await loadOrder(orderId), payment };
}

/** Отмена неоплаченного заказа с возвратом остатков на склад. */
export async function cancelOrder(
  orderId: number,
  actor: { id: number; role: 'customer' | 'admin' },
): Promise<OrderDto> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (actor.role !== 'admin' && order.user_id !== actor.id) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status !== 'pending_payment') {
      throw new HttpError(
        409,
        `Отменить можно только неоплаченный заказ (текущий статус: "${order.status}")`,
      );
    }

    await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
      [orderId],
    );
    // Возвращаем зарезервированные остатки на склад одним запросом.
    await client.query(
      `UPDATE products p
       SET stock = p.stock + oi.quantity
       FROM order_items oi
       WHERE oi.order_id = $1 AND p.id = oi.product_id`,
      [orderId],
    );
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return loadOrder(orderId);
}

export async function listOrders(opts: {
  /** null — все заказы (админ), иначе только заказы конкретного пользователя. */
  userId: number | null;
  status?: OrderStatus;
  limit: number;
  offset: number;
}): Promise<{ items: OrderDto[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (opts.userId !== null) {
    params.push(opts.userId);
    conditions.push(`o.user_id = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    conditions.push(`o.status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(opts.limit, opts.offset);

  const { rows: orderRows } = await pool.query<OrderRecord>(
    `SELECT o.* FROM orders o ${where} ORDER BY o.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const { rows: countRows } = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM orders o ${where}`,
    params.slice(0, params.length - 2),
  );

  const ids = orderRows.map((row) => row.id);
  const { rows: itemRows } = await pool.query<OrderItemRecord>(
    `SELECT * FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id`,
    [ids],
  );

  const itemsByOrder = new Map<number, OrderItemRecord[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }

  return {
    items: orderRows.map((order) => toOrderDto(order, itemsByOrder.get(order.id) ?? [])),
    total: Number(countRows[0].total),
  };
}

export async function getOrderForActor(
  orderId: number,
  actor: { id: number; role: 'customer' | 'admin' },
): Promise<OrderDto> {
  const order = await loadOrder(orderId);
  if (actor.role !== 'admin' && order.userId !== actor.id) {
    throw new HttpError(403, 'Нет доступа к этому заказу');
  }
  return order;
}
