import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { pool, Queryable, withTransaction } from '../db';
import { HttpError } from '../errors';
import { Currency, formatMoney, MIN_PAYMENT_MINOR } from '../currency';
import { can } from '../permissions';
import { calculatePricing, DiscountType, normalizePromoCode } from '../pricing';
import { dispatchNotification, queueNotification } from './notifications';
import { CardDetails, chargeCard, refundCard } from './paymentGateway';
import * as paypal from './paypalGateway';

/**
 * pending -> paid -> delivered (администратор), pending/paid -> cancelled.
 * Доставленный заказ отменить нельзя; отмена оплаченного заказа делает возврат денег.
 */
export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
}

export interface Order {
  id: number;
  userId: number;
  status: OrderStatus;
  /** Валюта заказа (одна на весь заказ); суммы — в минорных единицах этой валюты. */
  currency: Currency;
  /** Сумма позиций «цена × количество» до скидки. */
  subtotalKopecks: number;
  discountKopecks: number;
  discountPercent: number;
  discountType: DiscountType | null;
  promoCode: string | null;
  /** Сумма К ОПЛАТЕ после скидки: по ней идут оплата, возврат и проверка минимальной суммы. */
  totalKopecks: number;
  createdAt: string;
  paidAt: string | null;
  /** Признак «сборка начата»: после него заказ отменить нельзя. */
  assemblyStarted: boolean;
  assemblyStartedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  /** Причина отмены, указанная отменившим, и его id (null для заказов, отменённых до появления поля). */
  cancelReason: string | null;
  cancelledBy: number | null;
  items: OrderItem[];
  /** Возврат денег по заказу (если он был начат при отмене оплаченного заказа). */
  refund: Refund | null;
}

export interface Refund {
  id: number;
  paymentId: number;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  status: 'pending' | 'succeeded' | 'failed';
  /** Причина отмены заказа, по которой сделан возврат. */
  reason: string | null;
  failureReason: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type PaymentMethod = 'card' | 'paypal';

export interface Payment {
  id: number;
  orderId: number;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  cardLast4: string | null;
  gatewayReference: string | null;
  failureReason: string | null;
  createdAt: string;
}

const ORDER_SELECT = `
  SELECT o.id, o.user_id, o.status, o.currency, o.subtotal_kopecks, o.discount_kopecks, o.discount_percent,
         o.discount_type, o.promo_code, o.total_kopecks, o.created_at, o.paid_at, o.assembly_started_at, o.delivered_at, o.cancelled_at,
         o.cancel_reason, o.cancelled_by,
         (SELECT json_build_object(
                   'id', r.id,
                   'paymentId', r.payment_id,
                   'method', r.method,
                   'amountKopecks', r.amount_kopecks,
                   'currency', r.currency,
                   'status', r.status,
                   'reason', r.reason,
                   'failureReason', r.failure_reason,
                   'createdAt', r.created_at,
                   'completedAt', r.completed_at)
          FROM refunds r WHERE r.order_id = o.id) AS refund,
         COALESCE(
           json_agg(json_build_object(
             'productId', i.product_id,
             'name', i.product_name,
             'priceKopecks', i.price_kopecks,
             'quantity', i.quantity
           ) ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL),
           '[]'::json
         ) AS items
  FROM orders o
  LEFT JOIN order_items i ON i.order_id = o.id`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toOrder(row: any): Order {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    currency: row.currency,
    subtotalKopecks: row.subtotal_kopecks,
    discountKopecks: row.discount_kopecks,
    discountPercent: row.discount_percent,
    discountType: row.discount_type,
    promoCode: row.promo_code,
    totalKopecks: row.total_kopecks,
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    assemblyStarted: row.assembly_started_at !== null,
    assemblyStartedAt: row.assembly_started_at ? row.assembly_started_at.toISOString() : null,
    deliveredAt: row.delivered_at ? row.delivered_at.toISOString() : null,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    cancelReason: row.cancel_reason,
    cancelledBy: row.cancelled_by,
    items: row.items,
    refund: row.refund,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPayment(row: any): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    method: row.method,
    amountKopecks: row.amount_kopecks,
    currency: row.currency,
    status: row.status,
    cardLast4: row.card_last4,
    gatewayReference: row.gateway_reference,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
  };
}

/** Заказ с проверкой доступа: покупатель видит только свои, администратор — любые. */
export async function getOrder(user: AuthUser, orderId: number, db: Queryable = pool): Promise<Order> {
  const { rows } = await db.query(`${ORDER_SELECT} WHERE o.id = $1 GROUP BY o.id`, [orderId]);
  const row = rows[0];
  // Чужой заказ маскируем под 404, чтобы не раскрывать его существование.
  if (!row || (row.user_id !== user.id && !can(user.role, 'orders:read_all'))) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return toOrder(row);
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  userId?: number; // учитывается только для администратора
  limit: number;
  offset: number;
}

export async function listOrders(
  user: AuthUser,
  filter: ListOrdersFilter,
): Promise<{ items: Order[]; total: number; limit: number; offset: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  // Менеджер и администратор видят заказы всех покупателей, покупатель — только свои.
  const ownerId = can(user.role, 'orders:read_all') ? filter.userId : user.id;
  if (ownerId !== undefined) {
    params.push(ownerId);
    conditions.push(`o.user_id = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    conditions.push(`o.status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await pool.query(`SELECT count(*) AS total FROM orders o ${where}`, params);
  const total: number = countRes.rows[0].total;

  const pageParams = [...params, filter.limit, filter.offset];
  const { rows } = await pool.query(
    `${ORDER_SELECT} ${where} GROUP BY o.id ORDER BY o.id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    pageParams,
  );
  return { items: rows.map(toOrder), total, limit: filter.limit, offset: filter.offset };
}

/**
 * Оформление заказа из корзины покупателя.
 * В одной транзакции: проверка остатков, расчёт скидки, создание заказа, списание остатков, очистка корзины.
 * `promoCode` — промокод, который покупатель ввёл при оформлении (необязателен); неизвестный код — 422.
 * В заказ записывается и сумма до скидки, и скидка, а `totalKopecks` — сумма к оплате после скидки.
 */
export async function createOrderFromCart(user: AuthUser, promoCode?: string): Promise<Order> {
  const promo = normalizePromoCode(promoCode); // проверяем до обращения к БД
  const orderId = await withTransaction(async (c) => {
    // Сериализуем параллельные оформления одного и того же покупателя (двойной клик и т.п.):
    // вторая транзакция дождётся первой и увидит уже пустую корзину.
    await c.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);

    // Блокируем строки товаров в порядке id — единый порядок блокировок исключает взаимные блокировки.
    const { rows: lines } = await c.query(
      `SELECT p.id, p.name, p.price_kopecks, p.currency, p.stock, p.is_active, ci.quantity
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1
       ORDER BY p.id
       FOR UPDATE OF p`,
      [user.id],
    );

    if (lines.length === 0) {
      throw new HttpError(409, 'cart_empty', 'Корзина пуста');
    }

    // Один заказ — одна валюта. Корзина с разными валютами могла получиться, если администратор
    // сменил валюту товара уже после добавления в корзину.
    const currencies = [...new Set<Currency>(lines.map((l) => l.currency))];
    if (currencies.length > 1) {
      throw new HttpError(
        409,
        'currency_mismatch',
        'В одном заказе нельзя смешивать товары в разных валютах: оставьте в корзине товары одной валюты',
        { currencies },
      );
    }
    const currency = currencies[0];

    const problems = lines
      .filter((l) => !l.is_active || l.stock < l.quantity)
      .map((l) => ({
        productId: l.id,
        name: l.name,
        requested: l.quantity,
        available: l.is_active ? l.stock : 0,
      }));
    if (problems.length > 0) {
      throw new HttpError(409, 'insufficient_stock', 'Некоторых товаров нет в нужном количестве', problems);
    }

    const subtotal = lines.reduce((sum, l) => sum + l.price_kopecks * l.quantity, 0);
    const pricing = calculatePricing(subtotal, currency, promo);

    const orderRes = await c.query(
      `INSERT INTO orders (user_id, status, currency, subtotal_kopecks, discount_kopecks, discount_percent,
                           discount_type, promo_code, total_kopecks)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        user.id,
        currency,
        pricing.subtotalKopecks,
        pricing.discountKopecks,
        pricing.discountPercent,
        pricing.discountType,
        pricing.promoCode,
        pricing.totalKopecks,
      ],
    );
    const id: number = orderRes.rows[0].id;

    await c.query(
      `INSERT INTO order_items (order_id, product_id, product_name, price_kopecks, quantity)
       SELECT $1, p.id, p.name, p.price_kopecks, ci.quantity
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $2
       ORDER BY p.id`,
      [id, user.id],
    );

    // Строки товаров уже заблокированы выше. Условие stock >= quantity — дополнительная страховка.
    const upd = await c.query(
      `UPDATE products p
       SET stock = p.stock - ci.quantity, updated_at = now()
       FROM cart_items ci
       WHERE ci.user_id = $1 AND ci.product_id = p.id AND p.stock >= ci.quantity`,
      [user.id],
    );
    if (upd.rowCount !== lines.length) {
      throw new HttpError(409, 'insufficient_stock', 'Остатки изменились, повторите оформление');
    }

    await c.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    return id;
  });

  return getOrder(user, orderId);
}

/**
 * Блокирует заказ на время транзакции и проверяет доступ:
 * 'own' — только заказ самого пользователя, 'any' — любой заказ (решение о праве принимает вызывающий).
 * Чужой заказ при 'own' маскируется под 404.
 */
async function lockOrder(c: PoolClient, user: AuthUser, orderId: number, access: 'own' | 'any') {
  const { rows } = await c.query(
    `SELECT id, user_id, status, total_kopecks, currency, assembly_started_at FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  const row = rows[0];
  if (!row || (access === 'own' && row.user_id !== user.id)) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return row as {
    id: number;
    user_id: number;
    status: OrderStatus;
    total_kopecks: number;
    currency: Currency;
    assembly_started_at: Date | null;
  };
}

/**
 * Завершает отмену внутри транзакции: возвращает остатки на склад, аннулирует незавершённые
 * PayPal-оплаты, ставит статус `cancelled` (с причиной и автором отмены) и кладёт уведомление
 * с причиной покупателю в очередь.
 * Вызывающий уже держит блокировку строки заказа. Возвращает id уведомления.
 */
async function finalizeCancellation(
  c: PoolClient,
  order: { id: number; user_id: number },
  refund: { amountKopecks: number; currency: Currency; method: PaymentMethod } | null,
  cancel: { reason: string; cancelledBy: number },
): Promise<number> {
  // Единый порядок блокировок товаров (по id) — как и при оформлении заказа.
  await c.query(
    `SELECT id FROM products
     WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1)
     ORDER BY id
     FOR UPDATE`,
    [order.id],
  );
  await c.query(
    `UPDATE products p
     SET stock = p.stock + i.quantity, updated_at = now()
     FROM order_items i
     WHERE i.order_id = $1 AND i.product_id = p.id`,
    [order.id],
  );
  await c.query(
    `UPDATE paypal_checkouts SET status = 'voided' WHERE order_id = $1 AND status = 'created'`,
    [order.id],
  );
  await c.query(
    `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3
     WHERE id = $1`,
    [order.id, cancel.reason, cancel.cancelledBy],
  );

  const where = refund?.method === 'paypal' ? 'на ваш аккаунт PayPal' : 'на вашу карту';
  return queueNotification(c, {
    userId: order.user_id,
    orderId: order.id,
    type: refund ? 'order_cancelled_refunded' : 'order_cancelled',
    subject: `Заказ №${order.id} отменён`,
    body: refund
      ? `Заказ №${order.id} отменён. Возврат ${formatMoney(refund.amountKopecks, refund.currency)} оформлен ${where}; ` +
        `зачисление может занять несколько дней. Товары возвращены на склад. ` +
        `Причина отмены: ${cancel.reason}`
      : `Заказ №${order.id} отменён. Оплата не списывалась. Причина отмены: ${cancel.reason}`,
  });
}

type RefundOutcome =
  | { success: true; reference: string }
  | { success: false; reason: string; message: string };

/** Возврат через того же провайдера, которым платили. requestId — ключ идемпотентности. */
async function refundWithProvider(p: {
  method: PaymentMethod;
  requestId: string;
  chargeReference: string;
  amountKopecks: number;
  currency: Currency; // валюта заказа и исходного платежа
  cardLast4: string | null;
  reason: string; // причина отмены, указывается в возврате
}): Promise<RefundOutcome> {
  if (p.method === 'card') {
    return refundCard({
      requestId: p.requestId,
      chargeReference: p.chargeReference,
      amountKopecks: p.amountKopecks,
      currency: p.currency,
      cardLast4: p.cardLast4 ?? '',
      reason: p.reason,
    });
  }
  try {
    const r = await paypal.refundCapture({
      requestId: p.requestId,
      captureId: p.chargeReference,
      amountKopecks: p.amountKopecks,
      currency: p.currency,
      reason: p.reason,
    });
    return { success: true, reference: r.id };
  } catch (err) {
    if (err instanceof paypal.PayPalApiError) {
      return { success: false, reason: err.issue, message: err.message };
    }
    throw err;
  }
}

export type CancelResult =
  | { ok: true; order: Order }
  | { ok: false; message: string; reason: string; refundId: number };

/**
 * Отмена заказа (покупатель — свои, администратор — любые). `reason` — причина отмены, её передаёт
 * отменяющий; она сохраняется в заказе и в возврате, передаётся провайдеру и попадает в уведомление.
 *  - pending: отменяется сразу, остатки возвращаются;
 *  - paid: сначала возврат денег через того же провайдера (карта/PayPal), и только после успешного
 *    возврата заказ отменяется, остатки возвращаются, покупателю уходит уведомление;
 *    при отказе провайдера заказ остаётся оплаченным (отмену можно повторить);
 *  - если сборка заказа начата (и pending, и paid), отмена невозможна — 409 order_assembly_started
 *    (правило действует и для администратора);
 *  - delivered / cancelled: 409.
 *
 * Запрос к провайдеру выполняется вне транзакции БД, чтобы не держать блокировки на время внешнего вызова.
 * Поэтому процесс трёхфазный: (1) в транзакции фиксируем намерение — строка refunds со статусом pending;
 * (2) вызываем провайдера с ключом идемпотентности refund-<id>; (3) в транзакции фиксируем результат.
 * Если процесс упадёт между (2) и (3), строка останется pending, а повторная отмена безопасно повторит
 * запрос с тем же ключом и не вернёт деньги дважды.
 */
export async function cancelOrder(user: AuthUser, orderId: number, reason: string): Promise<CancelResult> {
  // Права: администратор отменяет любые заказы, покупатель — только свои. Менеджер и поддержка
  // не отменяют заказы и, следовательно, не делают возвраты (проверка дублирует маршрут).
  const access = can(user.role, 'orders:cancel_any') ? 'any' : can(user.role, 'orders:own') ? 'own' : null;
  if (!access) {
    throw new HttpError(403, 'forbidden', 'Отмена заказов и возвраты недоступны для вашей роли');
  }

  // Фаза 1
  const phase1 = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, access);

    if (order.status === 'delivered') {
      throw new HttpError(409, 'order_delivered', 'Доставленный заказ отменить нельзя');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_already_cancelled', 'Заказ уже отменён');
    }
    // После начала сборки отменить нельзя ни оплаченный, ни неоплаченный заказ (в т.ч. администратору).
    if (order.assembly_started_at) {
      throw new HttpError(
        409,
        'order_assembly_started',
        'Сборка заказа уже начата, отменить заказ нельзя',
        { assemblyStartedAt: order.assembly_started_at.toISOString() },
      );
    }

    if (order.status === 'pending') {
      const notificationId = await finalizeCancellation(c, order, null, { reason, cancelledBy: user.id });
      return { kind: 'done' as const, notificationId };
    }

    // status === 'paid': ищем успешную оплату, по ней и будет возврат.
    const payRes = await c.query(
      `SELECT id, method, amount_kopecks, currency, card_last4, gateway_reference
       FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id DESC LIMIT 1`,
      [orderId],
    );
    const pay = payRes.rows[0];
    if (!pay || !pay.gateway_reference) {
      throw new HttpError(500, 'payment_not_found', 'Не найдена успешная оплата заказа для возврата');
    }
    // Возврат идёт в валюте заказа (она же валюта платежа); расхождение — нарушение целостности данных.
    if (pay.currency !== order.currency) {
      throw new HttpError(500, 'currency_mismatch', 'Валюта платежа не совпадает с валютой заказа');
    }

    await c.query(
      `INSERT INTO refunds (payment_id, order_id, method, amount_kopecks, currency, reason)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (payment_id) DO NOTHING`,
      [pay.id, orderId, pay.method, pay.amount_kopecks, order.currency, reason],
    );
    // Повторная попытка после отказа провайдера: причина — та, что указана при повторной отмене.
    await c.query(
      `UPDATE refunds SET status = 'pending', failure_reason = NULL, completed_at = NULL, reason = $2
       WHERE payment_id = $1 AND status = 'failed'`,
      [pay.id, reason],
    );
    const refundRes = await c.query(
      `SELECT id, status, gateway_reference, reason FROM refunds WHERE payment_id = $1`,
      [pay.id],
    );
    const refund = refundRes.rows[0];

    return {
      kind: 'refund' as const,
      refundId: refund.id as number,
      // Причина, зафиксированная в возврате (при повторе зависшего возврата — исходная).
      reason: (refund.reason ?? reason) as string,
      alreadyRefunded: refund.status === 'succeeded',
      existingReference: refund.gateway_reference as string | null,
      method: pay.method as PaymentMethod,
      amountKopecks: pay.amount_kopecks as number,
      currency: order.currency,
      chargeReference: pay.gateway_reference as string,
      cardLast4: pay.card_last4 as string | null,
    };
  });

  if (phase1.kind === 'done') {
    await dispatchNotification(phase1.notificationId);
    return { ok: true, order: await getOrder(user, orderId) };
  }

  // Фаза 2: внешний вызов к провайдеру (вне транзакции).
  let outcome: RefundOutcome;
  if (phase1.alreadyRefunded) {
    outcome = { success: true, reference: phase1.existingReference ?? '' };
  } else {
    try {
      outcome = await refundWithProvider({
        method: phase1.method,
        requestId: `refund-${phase1.refundId}`,
        chargeReference: phase1.chargeReference,
        amountKopecks: phase1.amountKopecks,
        currency: phase1.currency,
        cardLast4: phase1.cardLast4,
        reason: phase1.reason,
      });
    } catch (err) {
      // Исход неизвестен: строка refunds остаётся pending, повторная отмена безопасна (идемпотентность).
      console.error('Ошибка вызова платёжного провайдера при возврате', phase1.refundId, err);
      throw new HttpError(502, 'refund_pending', 'Не удалось связаться с платёжным провайдером, повторите отмену позже');
    }
  }

  // Фаза 3
  const phase3 = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, access);

    if (order.status === 'cancelled') {
      // Параллельный запрос уже завершил отмену — повторять побочные эффекты нельзя.
      return { kind: 'already' as const };
    }
    if (order.status !== 'paid') {
      throw new HttpError(409, 'order_state_changed', 'Состояние заказа изменилось во время возврата');
    }

    if (!outcome.success) {
      await c.query(
        `UPDATE refunds SET status = 'failed', failure_reason = $2 WHERE id = $1`,
        [phase1.refundId, outcome.reason],
      );
      return { kind: 'failed' as const, reason: outcome.reason, message: outcome.message };
    }

    await c.query(
      `UPDATE refunds SET status = 'succeeded', gateway_reference = $2, completed_at = now(), failure_reason = NULL
       WHERE id = $1 AND status <> 'succeeded'`,
      [phase1.refundId, outcome.reference],
    );
    const notificationId = await finalizeCancellation(
      c,
      order,
      { amountKopecks: phase1.amountKopecks, currency: phase1.currency, method: phase1.method },
      { reason: phase1.reason, cancelledBy: user.id },
    );
    return { kind: 'cancelled' as const, notificationId };
  });

  if (phase3.kind === 'failed') {
    return { ok: false, message: phase3.message, reason: phase3.reason, refundId: phase1.refundId };
  }
  if (phase3.kind === 'cancelled') {
    await dispatchNotification(phase3.notificationId);
  }
  return { ok: true, order: await getOrder(user, orderId) };
}

/**
 * Начать сборку заказа (право orders:assemble, сейчас только администратор). Выставляет признак
 * «сборка начата»; с этого момента заказ нельзя отменить. Допустимо для оплаченного и для
 * неоплаченного заказа. Нельзя для отменённого, доставленного, при уже начатой сборке
 * и пока идёт возврат денег по заказу (иначе возврат и сборка разошлись бы).
 */
export async function startAssembly(admin: AuthUser, orderId: number): Promise<Order> {
  if (!can(admin.role, 'orders:assemble')) {
    throw new HttpError(403, 'forbidden', 'Недостаточно прав для начала сборки');
  }
  await withTransaction(async (c) => {
    const order = await lockOrder(c, admin, orderId, 'any');

    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён');
    }
    if (order.status === 'delivered') {
      throw new HttpError(409, 'order_already_delivered', 'Заказ уже доставлен');
    }
    if (order.assembly_started_at) {
      throw new HttpError(409, 'assembly_already_started', 'Сборка заказа уже начата');
    }
    const pending = await c.query(`SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'pending'`, [orderId]);
    if (pending.rowCount) {
      throw new HttpError(409, 'refund_in_progress', 'По заказу идёт возврат денег, начать сборку нельзя');
    }

    await c.query(`UPDATE orders SET assembly_started_at = now() WHERE id = $1`, [orderId]);
  });
  return getOrder(admin, orderId);
}

/**
 * Отметить заказ доставленным (только администратор). Допустимо только из статуса paid.
 * После этого заказ нельзя отменить. Пока идёт возврат (refund pending) — нельзя.
 */
export async function markDelivered(admin: AuthUser, orderId: number): Promise<Order> {
  if (!can(admin.role, 'orders:deliver')) {
    throw new HttpError(403, 'forbidden', 'Недостаточно прав для отметки доставки');
  }
  const notificationId = await withTransaction(async (c) => {
    const order = await lockOrder(c, admin, orderId, 'any');

    if (order.status === 'delivered') {
      throw new HttpError(409, 'order_already_delivered', 'Заказ уже доставлен');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён');
    }
    if (order.status !== 'paid') {
      throw new HttpError(409, 'order_not_paid', 'Доставить можно только оплаченный заказ');
    }
    const pending = await c.query(`SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'pending'`, [orderId]);
    if (pending.rowCount) {
      throw new HttpError(409, 'refund_in_progress', 'По заказу идёт возврат денег, доставка невозможна');
    }

    await c.query(`UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`, [orderId]);
    return queueNotification(c, {
      userId: order.user_id,
      orderId,
      type: 'order_delivered',
      subject: `Заказ №${orderId} доставлен`,
      body: `Заказ №${orderId} доставлен. Спасибо за покупку!`,
    });
  });

  await dispatchNotification(notificationId);
  return getOrder(admin, orderId);
}

export type PayResult =
  | { ok: true; order: Order; payment: Payment }
  | { ok: false; payment: Payment; message: string };

/** Блокирует заказ и проверяет, что именно этот пользователь может его оплатить сейчас. */
async function lockPayableOrder(c: PoolClient, user: AuthUser, orderId: number) {
  // Видящим чужие заказы (менеджер, администратор) на чужой заказ отвечаем 403, остальным — 404.
  const order = await lockOrder(c, user, orderId, can(user.role, 'orders:read_all') ? 'any' : 'own');
  if (order.user_id !== user.id) {
    throw new HttpError(403, 'forbidden', 'Оплатить заказ может только его владелец');
  }
  if (order.status === 'paid' || order.status === 'delivered') {
    throw new HttpError(409, 'order_already_paid', 'Заказ уже оплачен');
  }
  if (order.status === 'cancelled') {
    throw new HttpError(409, 'order_cancelled', 'Заказ отменён, оплата невозможна');
  }
  // Бизнес-правило: заказ на сумму меньше минимума (100 RUB / 2 USD / 2 EUR) оплатить нельзя.
  // Проверка выполняется до обращения к любому платёжному провайдеру; такой заказ можно только отменить.
  const minimum = MIN_PAYMENT_MINOR[order.currency];
  if (order.total_kopecks < minimum) {
    throw new HttpError(
      422,
      'order_below_minimum_payment',
      `Заказ нельзя оплатить: сумма ${formatMoney(order.total_kopecks, order.currency)} ` +
        `меньше минимальной ${formatMoney(minimum, order.currency)}`,
      { totalKopecks: order.total_kopecks, minimumKopecks: minimum, currency: order.currency },
    );
  }
  return order;
}

async function insertPayment(
  c: PoolClient,
  p: {
    orderId: number;
    method: PaymentMethod;
    amountKopecks: number;
    currency: Currency;
    ok: boolean;
    cardLast4?: string;
    gatewayReference?: string;
    failureReason?: string;
  },
): Promise<Payment> {
  const { rows } = await c.query(
    `INSERT INTO payments (order_id, method, amount_kopecks, status, card_last4, gateway_reference, failure_reason, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      p.orderId,
      p.method,
      p.amountKopecks,
      p.ok ? 'succeeded' : 'failed',
      p.cardLast4 ?? null,
      p.gatewayReference ?? null,
      p.failureReason ?? null,
      p.currency,
    ],
  );
  return toPayment(rows[0]);
}

async function markPaid(c: PoolClient, orderId: number): Promise<void> {
  await c.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
}

/**
 * Оплата заказа картой через (заглушку) платёжного шлюза.
 * Оплачивать может только владелец заказа. Строка заказа заблокирована на время транзакции,
 * поэтому параллельная оплата или отмена того же заказа невозможны.
 * Отказ шлюза фиксируется в таблице payments, заказ остаётся неоплаченным.
 */
export async function payOrderByCard(user: AuthUser, orderId: number, card: CardDetails): Promise<PayResult> {
  const result = await withTransaction(async (c) => {
    const order = await lockPayableOrder(c, user, orderId);

    // Платёж проходит в валюте заказа.
    const charge = await chargeCard({
      orderId,
      amountKopecks: order.total_kopecks,
      currency: order.currency,
      card,
    });
    const payment = await insertPayment(c, {
      orderId,
      method: 'card',
      amountKopecks: order.total_kopecks,
      currency: order.currency,
      ok: charge.success,
      cardLast4: card.number.slice(-4),
      gatewayReference: charge.success ? charge.reference : undefined,
      failureReason: charge.success ? undefined : charge.reason,
    });

    if (!charge.success) {
      return { ok: false as const, payment, message: charge.message };
    }
    await markPaid(c, orderId);
    return { ok: true as const, payment };
  });

  if (!result.ok) return result;
  return { ok: true, payment: result.payment, order: await getOrder(user, orderId) };
}

export interface PayPalCheckout {
  paypalOrderId: string;
  approvalUrl: string;
  amountKopecks: number;
  currency: Currency;
}

/**
 * PayPal, шаг 1: создать PayPal-заказ на сумму заказа и вернуть ссылку, по которой
 * покупатель подтверждает платёж. Повторный вызов аннулирует предыдущую незавершённую попытку.
 */
export async function startPayPalPayment(user: AuthUser, orderId: number): Promise<PayPalCheckout> {
  return withTransaction(async (c) => {
    const order = await lockPayableOrder(c, user, orderId);

    await c.query(
      `UPDATE paypal_checkouts SET status = 'voided' WHERE order_id = $1 AND status = 'created'`,
      [orderId],
    );

    const pp = await paypal.createOrder({
      amountKopecks: order.total_kopecks,
      currency: order.currency,
      referenceId: String(orderId),
    });
    const approve = pp.links.find((l) => l.rel === 'approve');
    if (!approve) throw new HttpError(502, 'paypal_error', 'PayPal не вернул ссылку для подтверждения');

    await c.query(
      `INSERT INTO paypal_checkouts (paypal_order_id, order_id, amount_kopecks, currency) VALUES ($1, $2, $3, $4)`,
      [pp.id, orderId, order.total_kopecks, order.currency],
    );
    return {
      paypalOrderId: pp.id,
      approvalUrl: approve.href,
      amountKopecks: order.total_kopecks,
      currency: order.currency,
    };
  });
}

/**
 * PayPal, шаг 2: после подтверждения покупателем списать деньги (capture) и пометить заказ оплаченным.
 * Если покупатель ещё не подтвердил платёж — 409, попытку можно повторить позже.
 * Отказ PayPal фиксируется в payments, заказ остаётся неоплаченным.
 */
export async function capturePayPalPayment(
  user: AuthUser,
  orderId: number,
  paypalOrderId: string,
): Promise<PayResult> {
  const result = await withTransaction(async (c) => {
    const order = await lockPayableOrder(c, user, orderId);

    const { rows } = await c.query(
      `SELECT status, amount_kopecks FROM paypal_checkouts
       WHERE paypal_order_id = $1 AND order_id = $2 FOR UPDATE`,
      [paypalOrderId, orderId],
    );
    const checkout = rows[0];
    if (!checkout) {
      throw new HttpError(404, 'paypal_checkout_not_found', 'PayPal-платёж для этого заказа не найден');
    }
    if (checkout.status !== 'created') {
      throw new HttpError(409, 'paypal_checkout_closed', 'Эта попытка оплаты PayPal уже завершена или аннулирована');
    }

    let capture: paypal.PayPalCapture;
    try {
      capture = await paypal.captureOrder(paypalOrderId);
    } catch (err) {
      if (!(err instanceof paypal.PayPalApiError)) throw err;
      if (err.issue === 'ORDER_NOT_APPROVED') {
        throw new HttpError(409, 'paypal_not_approved', err.message);
      }
      if (err.issue === 'INSTRUMENT_DECLINED') {
        await c.query(`UPDATE paypal_checkouts SET status = 'failed' WHERE paypal_order_id = $1`, [paypalOrderId]);
        const payment = await insertPayment(c, {
          orderId,
          method: 'paypal',
          amountKopecks: order.total_kopecks,
          currency: order.currency,
          ok: false,
          gatewayReference: paypalOrderId,
          failureReason: err.issue,
        });
        return { ok: false as const, payment, message: err.message };
      }
      throw new HttpError(502, 'paypal_error', err.message);
    }

    const cap = capture.purchase_units[0]?.payments.captures[0];
    const paidKopecks =
      cap && cap.amount.currency_code === order.currency ? paypal.payPalValueToKopecks(cap.amount.value) : NaN;
    if (!cap || paidKopecks !== order.total_kopecks) {
      // Сумма или валюта не совпали с заказом — не засчитываем оплату; откат транзакции.
      throw new HttpError(
        502,
        'paypal_amount_mismatch',
        'Сумма или валюта списания PayPal не совпадает с заказом',
      );
    }

    await c.query(`UPDATE paypal_checkouts SET status = 'completed' WHERE paypal_order_id = $1`, [paypalOrderId]);
    const payment = await insertPayment(c, {
      orderId,
      method: 'paypal',
      amountKopecks: order.total_kopecks,
      currency: order.currency,
      ok: true,
      gatewayReference: cap.id,
    });
    await markPaid(c, orderId);
    return { ok: true as const, payment };
  });

  if (!result.ok) return result;
  return { ok: true, payment: result.payment, order: await getOrder(user, orderId) };
}
