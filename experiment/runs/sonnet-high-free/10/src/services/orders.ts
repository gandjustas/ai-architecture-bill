import type { PoolClient } from 'pg';
import type { AuthUser } from '../auth';
import { pool, Queryable, withTransaction } from '../db';
import { HttpError } from '../errors';
import { Currency, formatMoney, MIN_PAYMENT_MINOR } from '../currency';
import { can } from '../permissions';
import { calculatePricing, DiscountType, netOfSubtotal, normalizePromoCode } from '../pricing';
import { DeliveryAddress, inUserRegion, normalizeRegion } from '../regions';
import { dispatchNotification, queueNotification } from './notifications';
import { CardDetails, chargeCard, refundCard } from './paymentGateway';
import * as paypal from './paypalGateway';

/**
 * pending -> paid -> delivered (администратор), pending/paid -> cancelled.
 *
 * `pending` — заказ не полностью оплачен: платежей ещё нет или они покрывают только часть суммы
 * (смотрите `paidKopecks` / `remainingKopecks`). Заказ становится `paid`, когда сумма успешных
 * платежей достигает суммы заказа; переплата запрещена. Доставленный заказ отменить нельзя;
 * при отмене возвращаются ВСЕ успешные платежи.
 */
export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: number;
  name: string;
  priceKopecks: number;
  quantity: number;
  /** Сколько штук уже возвращено возвратами по позициям (включая ожидающий завершения возврат). */
  returnedQuantity: number;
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
  /** Сумма успешных платежей по заказу (в т.ч. уже возвращённых при отмене). */
  paidKopecks: number;
  /** Сколько ещё осталось доплатить: для неоплаченного заказа total − paid, иначе 0. */
  remainingKopecks: number;
  /** Адрес доставки, указанный при оформлении (null у заказов, оформленных до появления адресов). */
  deliveryAddress: DeliveryAddress | null;
  /**
   * Регион доставки (нормализованный), взят из адреса доставки. По нему менеджер, поддержка и
   * администратор получают доступ к заказу: только если он совпадает с их регионом.
   */
  deliveryRegion: string | null;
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
  /** Сколько денег уже возвращено покупателю (сумма выполненных платёжных возвратов). */
  refundedKopecks: number;
  /**
   * Платёжные возвраты по заказу: по строке на каждый затронутый платёж — при отмене заказа и в рамках
   * возвратов по позициям (`returnId`). Один платёж может иметь несколько возвратов.
   */
  refunds: Refund[];
  /** Возвраты за часть позиций (без отмены заказа), от старых к новым. */
  returns: OrderReturn[];
}

/** Возврат за часть позиций заказа. `pending` — не завершён (нужно повторить, см. README). */
export interface OrderReturn {
  id: number;
  status: 'pending' | 'succeeded';
  /** Сумма возврата: стоимость возвращаемых позиций с учётом скидки заказа. */
  amountKopecks: number;
  currency: Currency;
  reason: string;
  createdBy: number;
  createdAt: string;
  completedAt: string | null;
  items: { productId: number; name: string; quantity: number }[];
}

export interface Refund {
  id: number;
  /** Возврат по позициям, к которому относится строка; null — возврат при отмене заказа. */
  returnId: number | null;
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
         o.cancel_reason, o.cancelled_by, o.delivery_address, o.delivery_region,
         (SELECT COALESCE(SUM(p.amount_kopecks), 0)::bigint
          FROM payments p WHERE p.order_id = o.id AND p.status = 'succeeded') AS paid_kopecks,
         (SELECT COALESCE(SUM(r.amount_kopecks), 0)::bigint
          FROM refunds r WHERE r.order_id = o.id AND r.status = 'succeeded') AS refunded_kopecks,
         COALESCE((SELECT json_agg(json_build_object(
                   'id', rt.id,
                   'status', rt.status,
                   'amountKopecks', rt.amount_kopecks,
                   'currency', rt.currency,
                   'reason', rt.reason,
                   'createdBy', rt.created_by,
                   'createdAt', rt.created_at,
                   'completedAt', rt.completed_at,
                   'items', (SELECT COALESCE(json_agg(json_build_object(
                               'productId', oi.product_id,
                               'name', oi.product_name,
                               'quantity', ri.quantity) ORDER BY ri.id), '[]'::json)
                             FROM order_return_items ri
                             JOIN order_items oi ON oi.id = ri.order_item_id
                             WHERE ri.return_id = rt.id)) ORDER BY rt.id)
          FROM order_returns rt WHERE rt.order_id = o.id), '[]'::json) AS returns,
         COALESCE((SELECT json_agg(json_build_object(
                   'id', r.id,
                   'returnId', r.return_id,
                   'paymentId', r.payment_id,
                   'method', r.method,
                   'amountKopecks', r.amount_kopecks,
                   'currency', r.currency,
                   'status', r.status,
                   'reason', r.reason,
                   'failureReason', r.failure_reason,
                   'createdAt', r.created_at,
                   'completedAt', r.completed_at) ORDER BY r.id)
          FROM refunds r WHERE r.order_id = o.id), '[]'::json) AS refunds,
         COALESCE(
           json_agg(json_build_object(
             'productId', i.product_id,
             'name', i.product_name,
             'priceKopecks', i.price_kopecks,
             'quantity', i.quantity,
             'returnedQuantity', COALESCE((SELECT SUM(ri.quantity) FROM order_return_items ri WHERE ri.order_item_id = i.id), 0)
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
    paidKopecks: row.paid_kopecks,
    remainingKopecks: row.status === 'pending' ? Math.max(row.total_kopecks - row.paid_kopecks, 0) : 0,
    deliveryAddress: row.delivery_address,
    deliveryRegion: row.delivery_region,
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    assemblyStarted: row.assembly_started_at !== null,
    assemblyStartedAt: row.assembly_started_at ? row.assembly_started_at.toISOString() : null,
    deliveredAt: row.delivered_at ? row.delivered_at.toISOString() : null,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    cancelReason: row.cancel_reason,
    cancelledBy: row.cancelled_by,
    items: row.items,
    refundedKopecks: row.refunded_kopecks,
    refunds: row.refunds,
    returns: row.returns,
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

/**
 * Доступ к заказу: покупатель — только к своему; менеджер и администратор (право orders:read_all) —
 * только к заказам своего региона доставки. Всё остальное маскируется под 404, чтобы не раскрывать
 * существование заказа.
 */
function canAccessOrder(user: AuthUser, order: { user_id: number; delivery_region: string | null }): boolean {
  if (order.user_id === user.id && can(user.role, 'orders:own')) return true;
  return can(user.role, 'orders:read_all') && inUserRegion(user, order.delivery_region);
}

export async function getOrder(user: AuthUser, orderId: number, db: Queryable = pool): Promise<Order> {
  const { rows } = await db.query(`${ORDER_SELECT} WHERE o.id = $1 GROUP BY o.id`, [orderId]);
  const row = rows[0];
  if (!row || !canAccessOrder(user, row)) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return toOrder(row);
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  userId?: number; // учитывается только для менеджера и администратора
  limit: number;
  offset: number;
}

export async function listOrders(
  user: AuthUser,
  filter: ListOrdersFilter,
): Promise<{ items: Order[]; total: number; limit: number; offset: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (can(user.role, 'orders:read_all')) {
    // Менеджер и администратор видят заказы покупателей только СВОЕГО региона доставки.
    // Без региона у сотрудника нет ни одного заказа.
    if (user.region === null) {
      return { items: [], total: 0, limit: filter.limit, offset: filter.offset };
    }
    params.push(user.region);
    conditions.push(`o.delivery_region = $${params.length}`);
    if (filter.userId !== undefined) {
      params.push(filter.userId);
      conditions.push(`o.user_id = $${params.length}`);
    }
  } else {
    // Покупатель видит только свои заказы (в любом регионе).
    params.push(user.id);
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
 * `address` — адрес доставки, который покупатель указывает при оформлении; из него берётся регион
 * доставки заказа (он определяет, кто из сотрудников видит и отменяет заказ).
 * `promoCode` — промокод, который покупатель ввёл при оформлении (необязателен); неизвестный код — 422.
 * В заказ записывается и сумма до скидки, и скидка, а `totalKopecks` — сумма к оплате после скидки.
 */
export async function createOrderFromCart(
  user: AuthUser,
  address: DeliveryAddress,
  promoCode?: string,
): Promise<Order> {
  const promo = normalizePromoCode(promoCode); // проверяем до обращения к БД
  const deliveryRegion = normalizeRegion(address.region);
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
                           discount_type, promo_code, total_kopecks, delivery_address, delivery_region)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        user.id,
        currency,
        pricing.subtotalKopecks,
        pricing.discountKopecks,
        pricing.discountPercent,
        pricing.discountType,
        pricing.promoCode,
        pricing.totalKopecks,
        JSON.stringify(address),
        deliveryRegion,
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
 * 'own' — только заказ самого пользователя (покупатель);
 * 'region' — заказ своего региона доставки (менеджер/администратор; сами права на действие
 * проверяет вызывающий). Заказ, к которому нет доступа, маскируется под 404.
 */
async function lockOrder(c: PoolClient, user: AuthUser, orderId: number, access: 'own' | 'region') {
  const { rows } = await c.query(
    `SELECT id, user_id, status, total_kopecks, subtotal_kopecks, discount_percent, currency,
            assembly_started_at, delivery_region
     FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  const row = rows[0];
  const allowed = row && (access === 'own' ? row.user_id === user.id : inUserRegion(user, row.delivery_region));
  if (!allowed) {
    throw new HttpError(404, 'order_not_found', 'Заказ не найден');
  }
  return row as {
    id: number;
    user_id: number;
    status: OrderStatus;
    total_kopecks: number;
    subtotal_kopecks: number;
    discount_percent: number;
    currency: Currency;
    assembly_started_at: Date | null;
    delivery_region: string | null;
  };
}

/** Сумма успешных платежей по заказу. Вызывать под блокировкой строки заказа. */
async function sumSucceededPayments(c: PoolClient, orderId: number): Promise<number> {
  const { rows } = await c.query(
    `SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS paid FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  return rows[0].paid;
}

/**
 * Отмена по заказу «в процессе»: хотя бы один платёжный возврат ПРИ ОТМЕНЕ (return_id IS NULL) уже
 * выполнен или выполняется. Пока отмена не доведена до конца (повторите cancel), нельзя принимать новые
 * платежи, начинать сборку, отмечать доставку и возвращать позиции: деньги по заказу частично уже вернулись.
 * Возвраты, которые все закончились отказом (деньги не двигались), заказ не блокируют.
 * Возвраты по позициям сюда не входят: они не отменяют заказ и не мешают его дальнейшей жизни.
 */
async function hasRefundInFlight(c: PoolClient, orderId: number): Promise<boolean> {
  const { rowCount } = await c.query(
    `SELECT 1 FROM refunds WHERE order_id = $1 AND return_id IS NULL AND status IN ('pending', 'succeeded')`,
    [orderId],
  );
  return (rowCount ?? 0) > 0;
}

/** Незавершённый возврат по позициям (id) или null. Не больше одного на заказ (уникальный индекс). */
async function findOpenReturn(c: PoolClient, orderId: number): Promise<number | null> {
  const { rows } = await c.query(`SELECT id FROM order_returns WHERE order_id = $1 AND status = 'pending'`, [orderId]);
  return rows[0]?.id ?? null;
}

/** «300.00 RUB на карту, 200.00 RUB на аккаунт PayPal» — суммы возвратов по способам оплаты. */
function describeRefunds(refunds: { amountKopecks: number; currency: Currency; method: PaymentMethod }[]): string {
  const byMethod = new Map<PaymentMethod, number>();
  for (const r of refunds) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.amountKopecks);
  return [...byMethod.entries()]
    .map(([method, sum]) => `${formatMoney(sum, refunds[0].currency)} ${method === 'paypal' ? 'на аккаунт PayPal' : 'на карту'}`)
    .join(', ');
}

/**
 * Завершает отмену внутри транзакции: возвращает остатки на склад, аннулирует незавершённые
 * PayPal-оплаты, ставит статус `cancelled` (с причиной и автором отмены) и кладёт уведомление
 * с причиной покупателю в очередь.
 * `refunds` — все платёжные возвраты при отмене (пусто, если платежей не было или всё уже возвращено
 * возвратами по позициям); `returnedEarlierKopecks` — сколько уже возвращено по позициям до отмены.
 * На склад возвращаются только позиции, которые ещё не были возвращены возвратами по позициям.
 * Вызывающий уже держит блокировку строки заказа. Возвращает id уведомления.
 */
async function finalizeCancellation(
  c: PoolClient,
  order: { id: number; user_id: number },
  refunds: { amountKopecks: number; currency: Currency; method: PaymentMethod }[],
  cancel: { reason: string; cancelledBy: number; returnedEarlierKopecks: number; currency: Currency },
): Promise<number> {
  // Единый порядок блокировок товаров (по id) — как и при оформлении заказа.
  await c.query(
    `SELECT id FROM products
     WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1)
     ORDER BY id
     FOR UPDATE`,
    [order.id],
  );
  // Незавершённых возвратов по позициям здесь нет (отмена при них запрещена), поэтому в
  // order_return_items только завершённые — их позиции уже вернулись на склад.
  await c.query(
    `UPDATE products p
     SET stock = p.stock + (i.quantity - COALESCE(r.returned, 0)), updated_at = now()
     FROM order_items i
     LEFT JOIN (SELECT order_item_id, SUM(quantity)::int AS returned
                FROM order_return_items GROUP BY order_item_id) r ON r.order_item_id = i.id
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

  const refunded = refunds.length > 0;
  const total = refunds.reduce((sum, r) => sum + r.amountKopecks, 0);
  const earlier =
    cancel.returnedEarlierKopecks > 0
      ? ` Ранее по позициям заказа уже возвращено ${formatMoney(cancel.returnedEarlierKopecks, cancel.currency)}.`
      : '';
  let body: string;
  if (refunded) {
    body =
      `Заказ №${order.id} отменён. Возвращено ${formatMoney(total, refunds[0].currency)}: ${describeRefunds(refunds)}; ` +
      `зачисление может занять несколько дней.${earlier} Товары возвращены на склад. ` +
      `Причина отмены: ${cancel.reason}`;
  } else if (cancel.returnedEarlierKopecks > 0) {
    body = `Заказ №${order.id} отменён. Вся оплата уже возвращена ранее по позициям заказа.${earlier} Причина отмены: ${cancel.reason}`;
  } else {
    body = `Заказ №${order.id} отменён. Оплата не списывалась. Причина отмены: ${cancel.reason}`;
  }
  return queueNotification(c, {
    userId: order.user_id,
    orderId: order.id,
    type: refunded ? 'order_cancelled_refunded' : 'order_cancelled',
    subject: `Заказ №${order.id} отменён`,
    body,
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

export interface RefundFailure {
  refundId: number;
  paymentId: number;
  method: PaymentMethod;
  amountKopecks: number;
  reason: string;
  message: string;
}

export type CancelResult =
  | { ok: true; order: Order }
  | {
      ok: false;
      /** true — у части возвратов исход неизвестен (провайдер недоступен), повторите отмену позже. */
      pending: boolean;
      failures: RefundFailure[];
      /** id возвратов, которые уже выполнены (при повторной отмене они не повторяются). */
      completedRefundIds: number[];
    };

/** Одна запись плана возврата: по каждому успешному платежу заказа. */
interface RefundPlan {
  refundId: number;
  paymentId: number;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  chargeReference: string;
  cardLast4: string | null;
  reason: string;
  alreadyRefunded: boolean;
  existingReference: string | null;
}

type RefundAttempt =
  | { plan: RefundPlan; kind: 'succeeded'; reference: string }
  | { plan: RefundPlan; kind: 'declined'; reason: string; message: string }
  | { plan: RefundPlan; kind: 'unknown' };

/**
 * План платёжных возвратов заказа из таблицы refunds: `returnId` — возврат по позициям, null — возврат
 * при отмене заказа. Вызывать в транзакции, строки refunds уже должны существовать.
 */
async function loadRefundPlans(
  c: PoolClient,
  orderId: number,
  returnId: number | null,
  currency: Currency,
  fallbackReason: string,
): Promise<RefundPlan[]> {
  const { rows } = await c.query(
    `SELECT r.id, r.payment_id, r.status, r.gateway_reference, r.reason, r.amount_kopecks,
            p.method, p.card_last4, p.gateway_reference AS charge_reference
     FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE r.order_id = $1 AND ${returnId === null ? 'r.return_id IS NULL' : 'r.return_id = $2'}
     ORDER BY r.id`,
    returnId === null ? [orderId] : [orderId, returnId],
  );
  return rows.map((r: any) => ({
    refundId: r.id,
    paymentId: r.payment_id,
    method: r.method,
    amountKopecks: r.amount_kopecks,
    currency,
    chargeReference: r.charge_reference,
    cardLast4: r.card_last4,
    // Причина, зафиксированная в возврате (при повторе зависшего возврата — исходная).
    reason: r.reason ?? fallbackReason,
    alreadyRefunded: r.status === 'succeeded',
    existingReference: r.gateway_reference,
  }));
}

/**
 * Фаза 2: запросы к платёжным провайдерам (вне транзакции БД), по одному на каждую строку refunds.
 * Уже выполненные возвраты не повторяются. Ключ идемпотентности — refund-<id строки refunds>.
 */
async function callProviders(plans: RefundPlan[]): Promise<RefundAttempt[]> {
  const attempts: RefundAttempt[] = [];
  for (const plan of plans) {
    if (plan.alreadyRefunded) {
      attempts.push({ plan, kind: 'succeeded', reference: plan.existingReference ?? '' });
      continue;
    }
    try {
      const outcome = await refundWithProvider({
        method: plan.method,
        requestId: `refund-${plan.refundId}`,
        chargeReference: plan.chargeReference,
        amountKopecks: plan.amountKopecks,
        currency: plan.currency,
        cardLast4: plan.cardLast4,
        reason: plan.reason,
      });
      attempts.push(
        outcome.success
          ? { plan, kind: 'succeeded', reference: outcome.reference }
          : { plan, kind: 'declined', reason: outcome.reason, message: outcome.message },
      );
    } catch (err) {
      // Исход неизвестен: строка refunds остаётся pending, повтор безопасен (идемпотентность).
      console.error('Ошибка вызова платёжного провайдера при возврате', plan.refundId, err);
      attempts.push({ plan, kind: 'unknown' });
    }
  }
  return attempts;
}

/** Фаза 3 (в транзакции): записывает результаты запросов к провайдерам в refunds. */
async function recordAttempts(c: PoolClient, attempts: RefundAttempt[]): Promise<void> {
  for (const a of attempts) {
    if (a.kind === 'succeeded') {
      await c.query(
        `UPDATE refunds SET status = 'succeeded', gateway_reference = $2, completed_at = now(), failure_reason = NULL
         WHERE id = $1 AND status <> 'succeeded'`,
        [a.plan.refundId, a.reference],
      );
    } else if (a.kind === 'declined') {
      await c.query(`UPDATE refunds SET status = 'failed', failure_reason = $2 WHERE id = $1`, [
        a.plan.refundId,
        a.reason,
      ]);
    }
  }
}

/** Что не получилось (и что уже выполнено) — для ответа об ошибке возврата. */
function summarizeAttempts(attempts: RefundAttempt[]): {
  pending: boolean;
  failures: RefundFailure[];
  completedRefundIds: number[];
} {
  return {
    pending: attempts.some((a) => a.kind === 'unknown'),
    failures: attempts.flatMap((a): RefundFailure[] =>
      a.kind === 'succeeded'
        ? []
        : [
            {
              refundId: a.plan.refundId,
              paymentId: a.plan.paymentId,
              method: a.plan.method,
              amountKopecks: a.plan.amountKopecks,
              reason: a.kind === 'declined' ? a.reason : 'provider_unavailable',
              message: a.kind === 'declined' ? a.message : 'Не удалось связаться с платёжным провайдером',
            },
          ],
    ),
    completedRefundIds: attempts.filter((a) => a.kind === 'succeeded').map((a) => a.plan.refundId),
  };
}

/**
 * Отмена заказа (покупатель — свои, администратор — любые). `reason` — причина отмены, её передаёт
 * отменяющий; она сохраняется в заказе и в возвратах, передаётся провайдерам и попадает в уведомление.
 *  - заказ без успешных платежей: отменяется сразу, остатки возвращаются;
 *  - заказ с успешными платежами (оплаченный полностью ИЛИ частично): возвращаются ВСЕ успешные
 *    платежи, каждый — через того же провайдера, которым платили (карта/PayPal), в валюте заказа,
 *    отдельным возвратом (строка refunds). Только когда все возвраты выполнены, заказ отменяется,
 *    остатки возвращаются, покупателю уходит уведомление. Если хоть один провайдер отказал или
 *    недоступен, заказ НЕ отменяется, выполненные возвраты остаются выполненными, а отмену можно
 *    повторить — она добьёт оставшиеся (выполненные не повторяются). Пока отмена не доведена до конца,
 *    новые платежи, начало сборки и доставка заблокированы;
 *  - если сборка заказа начата, отмена невозможна — 409 order_assembly_started (и администратору);
 *  - delivered / cancelled: 409.
 *
 * Запросы к провайдерам идут вне транзакции БД, чтобы не держать блокировки на время внешних вызовов.
 * Поэтому процесс трёхфазный: (1) в транзакции фиксируем намерение — по строке refunds (pending) на каждый
 * платёж; (2) вызываем провайдеров с ключами идемпотентности refund-<id>; (3) в транзакции фиксируем
 * результат. Если процесс упадёт между (2) и (3), строки останутся pending, а повторная отмена безопасно
 * повторит запросы с теми же ключами и не вернёт деньги дважды.
 */
export async function cancelOrder(user: AuthUser, orderId: number, reason: string): Promise<CancelResult> {
  // Права: администратор отменяет заказы СВОЕГО региона доставки, покупатель — только свои. Менеджер
  // и поддержка не отменяют заказы и, следовательно, не делают возвраты (проверка дублирует маршрут).
  // Заказ другого региона для администратора выглядит как несуществующий (404).
  const access = can(user.role, 'orders:cancel_any') ? 'region' : can(user.role, 'orders:own') ? 'own' : null;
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

    // Пока не завершён возврат по позициям, отменять заказ нельзя: сначала его нужно довести до конца
    // (повторить), иначе деньги и остатки на складе разойдутся.
    const openReturnId = await findOpenReturn(c, orderId);
    if (openReturnId !== null) {
      throw new HttpError(
        409,
        'return_in_progress',
        `Возврат по позициям №${openReturnId} не завершён: повторите его, прежде чем отменять заказ`,
        { returnId: openReturnId },
      );
    }

    // Успешные платежи заказа и сколько по каждому уже возвращено возвратами по позициям.
    // При отмене возвращается всё, что ещё не возвращено: по каждому платежу — остаток (платёж − возвращённое).
    const payRes = await c.query(
      `SELECT p.id, p.method, p.amount_kopecks, p.currency, p.gateway_reference,
              COALESCE((SELECT SUM(r.amount_kopecks) FROM refunds r
                        WHERE r.payment_id = p.id AND r.return_id IS NOT NULL AND r.status = 'succeeded'), 0)::bigint
                AS returned_kopecks
       FROM payments p WHERE p.order_id = $1 AND p.status = 'succeeded' ORDER BY p.id`,
      [orderId],
    );

    if (payRes.rows.length === 0 && order.status === 'paid') {
      throw new HttpError(500, 'payment_not_found', 'Не найдена успешная оплата заказа для возврата');
    }

    let returnedEarlier = 0;
    for (const pay of payRes.rows) {
      returnedEarlier += pay.returned_kopecks;
      const remaining = pay.amount_kopecks - pay.returned_kopecks;
      if (remaining <= 0) continue; // платёж уже полностью возвращён по позициям
      if (!pay.gateway_reference) {
        throw new HttpError(500, 'payment_not_found', `У платежа ${pay.id} нет ссылки шлюза, возврат невозможен`);
      }
      // Возврат идёт в валюте заказа (она же валюта платежа); расхождение — нарушение целостности данных.
      if (pay.currency !== order.currency) {
        throw new HttpError(500, 'currency_mismatch', 'Валюта платежа не совпадает с валютой заказа');
      }
      await c.query(
        `INSERT INTO refunds (payment_id, order_id, method, amount_kopecks, currency, reason)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (payment_id) WHERE return_id IS NULL DO NOTHING`,
        [pay.id, orderId, pay.method, remaining, order.currency, reason],
      );
      // Повторная попытка после отказа провайдера: причина — та, что указана при повторной отмене.
      await c.query(
        `UPDATE refunds SET status = 'pending', failure_reason = NULL, completed_at = NULL, reason = $2
         WHERE payment_id = $1 AND return_id IS NULL AND status = 'failed'`,
        [pay.id, reason],
      );
    }

    const plans = await loadRefundPlans(c, orderId, null, order.currency, reason);
    const cancelInfo = { reason, cancelledBy: user.id, returnedEarlierKopecks: returnedEarlier, currency: order.currency };
    if (plans.length === 0) {
      // Платежей нет либо всё уже возвращено по позициям: возвращать провайдерам нечего.
      const notificationId = await finalizeCancellation(c, order, [], cancelInfo);
      return { kind: 'done' as const, notificationId };
    }
    return { kind: 'refund' as const, plans, cancelInfo };
  });

  if (phase1.kind === 'done') {
    await dispatchNotification(phase1.notificationId);
    return { ok: true, order: await getOrder(user, orderId) };
  }

  // Фаза 2: внешние вызовы к провайдерам (вне транзакции), по одному возврату на платёж.
  const attempts = await callProviders(phase1.plans);

  // Фаза 3: фиксируем результаты ВСЕХ возвратов (в том числе выполненных, если другие не прошли).
  const phase3 = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, access);

    if (order.status === 'cancelled') {
      // Параллельный запрос уже завершил отмену — повторять побочные эффекты нельзя.
      return { kind: 'already' as const };
    }
    if (order.status !== 'paid' && order.status !== 'pending') {
      throw new HttpError(409, 'order_state_changed', 'Состояние заказа изменилось во время возврата');
    }

    await recordAttempts(c, attempts);

    if (attempts.some((a) => a.kind !== 'succeeded')) {
      return { kind: 'failed' as const };
    }

    const notificationId = await finalizeCancellation(
      c,
      order,
      attempts.map((a) => ({
        amountKopecks: a.plan.amountKopecks,
        currency: a.plan.currency,
        method: a.plan.method,
      })),
      phase1.cancelInfo,
    );
    return { kind: 'cancelled' as const, notificationId };
  });

  if (phase3.kind === 'failed') {
    return { ok: false, ...summarizeAttempts(attempts) };
  }
  if (phase3.kind === 'cancelled') {
    await dispatchNotification(phase3.notificationId);
  }
  return { ok: true, order: await getOrder(user, orderId) };
}

export interface ReturnItemInput {
  productId: number;
  quantity: number;
}

export type ReturnResult =
  | { ok: true; order: Order; refund: OrderReturn }
  | {
      ok: false;
      /** true — у части платёжных возвратов исход неизвестен (провайдер недоступен). */
      pending: boolean;
      /** Возврат по позициям, который нужно повторить (POST /orders/:id/refunds/:returnId/retry). */
      returnId: number;
      failures: RefundFailure[];
      /** id платёжных возвратов, которые уже выполнены (при повторе они не повторяются). */
      completedRefundIds: number[];
    };

/**
 * Завершает возврат по позициям внутри транзакции: возвращает позиции на склад, помечает возврат
 * выполненным и кладёт уведомление покупателю в очередь. Вызывающий держит блокировку строки заказа.
 * `slices` — выполненные платёжные возвраты (пусто, если сумма возврата равна нулю). Возвращает id уведомления.
 */
async function finalizeReturn(
  c: PoolClient,
  order: { id: number; user_id: number; currency: Currency },
  ret: { id: number; amountKopecks: number; reason: string },
  slices: { amountKopecks: number; currency: Currency; method: PaymentMethod }[],
): Promise<number> {
  const { rows: items } = await c.query(
    `SELECT oi.product_id, oi.product_name, ri.quantity
     FROM order_return_items ri JOIN order_items oi ON oi.id = ri.order_item_id
     WHERE ri.return_id = $1 ORDER BY oi.product_id`,
    [ret.id],
  );
  // Единый порядок блокировок товаров (по id) — как при оформлении и отмене.
  await c.query(`SELECT id FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [
    items.map((i: any) => i.product_id),
  ]);
  await c.query(
    `UPDATE products p SET stock = p.stock + ri.quantity, updated_at = now()
     FROM order_return_items ri JOIN order_items oi ON oi.id = ri.order_item_id
     WHERE ri.return_id = $1 AND oi.product_id = p.id`,
    [ret.id],
  );
  await c.query(`UPDATE order_returns SET status = 'succeeded', completed_at = now() WHERE id = $1`, [ret.id]);

  const list = items.map((i: any) => `${i.product_name} × ${i.quantity}`).join(', ');
  const how = slices.length > 0 ? `: ${describeRefunds(slices)}; зачисление может занять несколько дней` : '';
  return queueNotification(c, {
    userId: order.user_id,
    orderId: order.id,
    type: 'order_items_refunded',
    subject: `Возврат по заказу №${order.id}`,
    body:
      `По заказу №${order.id} возвращены позиции: ${list}. ` +
      `Сумма возврата ${formatMoney(ret.amountKopecks, order.currency)}${how}. Причина возврата: ${ret.reason}`,
  });
}

/**
 * Возврат денег за часть позиций заказа БЕЗ его отмены (менеджер или администратор, заказ своего региона;
 * право refunds:create).
 *  - возможен для оплаченного (`paid`) и доставленного (`delivered`) заказа; нельзя для неоплаченного
 *    (409 order_not_paid), отменённого (409), при незавершённой отмене (409 refund_in_progress) и при
 *    незавершённом предыдущем возврате (409 return_in_progress);
 *  - `items` — позиции (productId) и количество; больше, чем осталось невозвращённым, нельзя (422);
 *  - сумма возврата — стоимость возвращаемых позиций с учётом скидки заказа: накопительно
 *    netOfSubtotal(возвращено_после) − netOfSubtotal(возвращено_до), поэтому несколько возвратов по заказу
 *    в сумме дают ровно оплаченное (`totalKopecks`) и не больше его; дополнительно проверяется, что сумма
 *    не превышает ещё не возвращённое по платежам (422 refund_exceeds_paid);
 *  - если заказ оплачен несколькими платежами, возврат распределяется по ним: сначала по самым свежим
 *    платежам, каждый возврат — тем же провайдером, которым платили, и не больше остатка по платежу.
 *    На каждый затронутый платёж — одна строка refunds;
 *  - позиции возвращаются на склад только когда ВСЕ платёжные возвраты выполнены. Если какой-то провайдер
 *    отказал или недоступен — ошибка 502, возврат остаётся незавершённым (pending), выполненные
 *    платёжные возвраты сохраняются, а завершить его можно через retryReturn.
 *
 * Как и при отмене, запросы к провайдерам идут вне транзакции (трёхфазно, ключи идемпотентности refund-<id>).
 */
export async function refundItems(
  user: AuthUser,
  orderId: number,
  items: ReturnItemInput[],
  reason: string,
): Promise<ReturnResult> {
  if (!can(user.role, 'refunds:create')) {
    throw new HttpError(403, 'forbidden', 'Возврат денег по позициям недоступен для вашей роли');
  }

  // Фаза 1: проверки, расчёт суммы, распределение по платежам, фиксация намерения.
  const phase1 = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, 'region');

    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён: деньги возвращаются при отмене');
    }
    if (order.status === 'pending') {
      throw new HttpError(409, 'order_not_paid', 'Вернуть деньги по позициям можно только у полностью оплаченного заказа');
    }
    if (await hasRefundInFlight(c, orderId)) {
      throw new HttpError(409, 'refund_in_progress', 'По заказу идёт отмена с возвратом денег, повторите отмену');
    }
    const openReturnId = await findOpenReturn(c, orderId);
    if (openReturnId !== null) {
      throw new HttpError(
        409,
        'return_in_progress',
        `Предыдущий возврат №${openReturnId} не завершён: повторите его`,
        { returnId: openReturnId },
      );
    }

    // Позиции заказа и сколько каждой уже возвращено.
    const { rows: lines } = await c.query(
      `SELECT i.id, i.product_id, i.price_kopecks, i.quantity,
              COALESCE((SELECT SUM(ri.quantity) FROM order_return_items ri WHERE ri.order_item_id = i.id), 0)::int AS returned
       FROM order_items i WHERE i.order_id = $1 ORDER BY i.id`,
      [orderId],
    );
    const byProduct = new Map<number, any>(lines.map((l: any) => [l.product_id, l]));

    let returnedBefore = 0; // стоимость (до скидки) уже возвращённых позиций
    for (const l of lines) returnedBefore += l.returned * l.price_kopecks;

    let thisSubtotal = 0; // стоимость (до скидки) возвращаемых сейчас позиций
    const chosen: { orderItemId: number; quantity: number }[] = [];
    for (const it of items) {
      const line = byProduct.get(it.productId);
      if (!line) {
        throw new HttpError(422, 'item_not_in_order', `Товара ${it.productId} нет в заказе`, { productId: it.productId });
      }
      const returnable = line.quantity - line.returned;
      if (it.quantity > returnable) {
        throw new HttpError(
          422,
          'quantity_exceeds_returnable',
          `Нельзя вернуть ${it.quantity} шт. товара ${it.productId}: осталось невозвращённых — ${returnable}`,
          { productId: it.productId, requested: it.quantity, returnable },
        );
      }
      thisSubtotal += it.quantity * line.price_kopecks;
      chosen.push({ orderItemId: line.id, quantity: it.quantity });
    }

    // Сумма возврата с учётом скидки заказа (накопительно — без накопления ошибок округления).
    const amount =
      netOfSubtotal(returnedBefore + thisSubtotal, order.discount_percent) -
      netOfSubtotal(returnedBefore, order.discount_percent);

    // Платежи заказа и сколько по каждому ещё можно вернуть (минус выполненные и ожидающие возвраты).
    const { rows: pays } = await c.query(
      `SELECT p.id, p.method, p.amount_kopecks, p.currency, p.gateway_reference,
              p.amount_kopecks - COALESCE((SELECT SUM(r.amount_kopecks) FROM refunds r
                                           WHERE r.payment_id = p.id AND r.status IN ('pending', 'succeeded')), 0)::bigint
                AS refundable
       FROM payments p WHERE p.order_id = $1 AND p.status = 'succeeded' ORDER BY p.id DESC`,
      [orderId],
    );
    const refundable = pays.reduce((sum: number, p: any) => sum + Math.max(p.refundable, 0), 0);
    if (amount > refundable) {
      throw new HttpError(
        422,
        'refund_exceeds_paid',
        `Сумма возврата ${formatMoney(amount, order.currency)} больше, чем ещё можно вернуть по оплате ` +
          `${formatMoney(refundable, order.currency)}`,
        { amountKopecks: amount, refundableKopecks: refundable, currency: order.currency },
      );
    }

    const retRes = await c.query(
      `INSERT INTO order_returns (order_id, amount_kopecks, currency, reason, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [orderId, amount, order.currency, reason, user.id],
    );
    const returnId: number = retRes.rows[0].id;
    for (const ch of chosen) {
      await c.query(`INSERT INTO order_return_items (return_id, order_item_id, quantity) VALUES ($1, $2, $3)`, [
        returnId,
        ch.orderItemId,
        ch.quantity,
      ]);
    }

    // Распределение по платежам: сначала самые свежие, не больше остатка по платежу.
    let left = amount;
    const slices: { amountKopecks: number; currency: Currency; method: PaymentMethod }[] = [];
    for (const pay of pays) {
      if (left <= 0) break;
      const take = Math.min(left, pay.refundable);
      if (take <= 0) continue;
      if (!pay.gateway_reference) {
        throw new HttpError(500, 'payment_not_found', `У платежа ${pay.id} нет ссылки шлюза, возврат невозможен`);
      }
      if (pay.currency !== order.currency) {
        throw new HttpError(500, 'currency_mismatch', 'Валюта платежа не совпадает с валютой заказа');
      }
      await c.query(
        `INSERT INTO refunds (payment_id, order_id, method, amount_kopecks, currency, reason, return_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [pay.id, orderId, pay.method, take, order.currency, reason, returnId],
      );
      slices.push({ amountKopecks: take, currency: order.currency, method: pay.method });
      left -= take;
    }

    if (slices.length === 0) {
      // Нулевая сумма (возвращаемые позиции дешевле минорной единицы после скидки): платить нечего,
      // позиции возвращаются на склад сразу.
      const notificationId = await finalizeReturn(c, order, { id: returnId, amountKopecks: amount, reason }, []);
      return { kind: 'done' as const, returnId, notificationId };
    }
    const plans = await loadRefundPlans(c, orderId, returnId, order.currency, reason);
    return { kind: 'refund' as const, returnId, plans };
  });

  if (phase1.kind === 'done') {
    await dispatchNotification(phase1.notificationId);
    return returnSucceeded(user, orderId, phase1.returnId);
  }
  return completeReturn(user, orderId, phase1.returnId, phase1.plans);
}

/**
 * Повторить незавершённый возврат по позициям (после ошибки 502): уже выполненные платёжные возвраты
 * не повторяются, остальные выполняются снова с теми же ключами идемпотентности. Когда все выполнены,
 * позиции возвращаются на склад и возврат завершается.
 */
export async function retryReturn(user: AuthUser, orderId: number, returnId: number): Promise<ReturnResult> {
  if (!can(user.role, 'refunds:create')) {
    throw new HttpError(403, 'forbidden', 'Возврат денег по позициям недоступен для вашей роли');
  }
  const plans = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, 'region');
    const { rows } = await c.query(`SELECT id, status, reason FROM order_returns WHERE id = $1 AND order_id = $2`, [
      returnId,
      orderId,
    ]);
    const ret = rows[0];
    if (!ret) throw new HttpError(404, 'return_not_found', 'Возврат по позициям не найден');
    if (ret.status === 'succeeded') {
      throw new HttpError(409, 'return_already_completed', 'Возврат уже завершён');
    }
    await c.query(
      `UPDATE refunds SET status = 'pending', failure_reason = NULL, completed_at = NULL
       WHERE return_id = $1 AND status = 'failed'`,
      [returnId],
    );
    return loadRefundPlans(c, orderId, returnId, order.currency, ret.reason);
  });
  return completeReturn(user, orderId, returnId, plans);
}

/** Фазы 2–3 возврата по позициям: запросы к провайдерам и фиксация результата (общие для создания и повтора). */
async function completeReturn(
  user: AuthUser,
  orderId: number,
  returnId: number,
  plans: RefundPlan[],
): Promise<ReturnResult> {
  const attempts = await callProviders(plans);

  const phase3 = await withTransaction(async (c) => {
    const order = await lockOrder(c, user, orderId, 'region');
    await recordAttempts(c, attempts);
    if (attempts.some((a) => a.kind !== 'succeeded')) return { kind: 'failed' as const };

    const { rows } = await c.query(
      `SELECT id, amount_kopecks, reason, status FROM order_returns WHERE id = $1 FOR UPDATE`,
      [returnId],
    );
    const ret = rows[0];
    if (ret.status === 'succeeded') {
      // Параллельный повтор уже завершил возврат — побочные эффекты (склад, уведомление) не повторяем.
      return { kind: 'already' as const };
    }
    const notificationId = await finalizeReturn(
      c,
      order,
      { id: ret.id, amountKopecks: ret.amount_kopecks, reason: ret.reason },
      attempts.map((a) => ({
        amountKopecks: a.plan.amountKopecks,
        currency: a.plan.currency,
        method: a.plan.method,
      })),
    );
    return { kind: 'done' as const, notificationId };
  });

  if (phase3.kind === 'failed') {
    return { ok: false, returnId, ...summarizeAttempts(attempts) };
  }
  if (phase3.kind === 'done') await dispatchNotification(phase3.notificationId);
  return returnSucceeded(user, orderId, returnId);
}

async function returnSucceeded(user: AuthUser, orderId: number, returnId: number): Promise<ReturnResult> {
  const order = await getOrder(user, orderId);
  const refund = order.returns.find((r) => r.id === returnId);
  if (!refund) throw new HttpError(500, 'return_not_found', 'Возврат не найден после выполнения');
  return { ok: true, order, refund };
}

/**
 * Начать сборку заказа (право orders:assemble, сейчас только администратор, и только для заказов
 * его региона доставки — иначе 404). Выставляет признак «сборка начата»; с этого момента заказ нельзя отменить. Допустимо для оплаченного и для
 * неоплаченного заказа. Нельзя для отменённого, доставленного, при уже начатой сборке
 * и пока отмена по заказу не доведена до конца (частично выполненные возвраты).
 */
export async function startAssembly(admin: AuthUser, orderId: number): Promise<Order> {
  if (!can(admin.role, 'orders:assemble')) {
    throw new HttpError(403, 'forbidden', 'Недостаточно прав для начала сборки');
  }
  await withTransaction(async (c) => {
    const order = await lockOrder(c, admin, orderId, 'region');

    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён');
    }
    if (order.status === 'delivered') {
      throw new HttpError(409, 'order_already_delivered', 'Заказ уже доставлен');
    }
    if (order.assembly_started_at) {
      throw new HttpError(409, 'assembly_already_started', 'Сборка заказа уже начата');
    }
    if (await hasRefundInFlight(c, orderId)) {
      throw new HttpError(409, 'refund_in_progress', 'По заказу идёт возврат денег, начать сборку нельзя');
    }

    await c.query(`UPDATE orders SET assembly_started_at = now() WHERE id = $1`, [orderId]);
  });
  return getOrder(admin, orderId);
}

/**
 * Отметить заказ доставленным (только администратор, только заказы его региона). Допустимо только из статуса paid
 * (заказ оплачен полностью). После этого заказ нельзя отменить. Пока отмена не доведена
 * до конца (частично выполненные возвраты) — нельзя.
 */
export async function markDelivered(admin: AuthUser, orderId: number): Promise<Order> {
  if (!can(admin.role, 'orders:deliver')) {
    throw new HttpError(403, 'forbidden', 'Недостаточно прав для отметки доставки');
  }
  const notificationId = await withTransaction(async (c) => {
    const order = await lockOrder(c, admin, orderId, 'region');

    if (order.status === 'delivered') {
      throw new HttpError(409, 'order_already_delivered', 'Заказ уже доставлен');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'order_cancelled', 'Заказ отменён');
    }
    if (order.status !== 'paid') {
      throw new HttpError(409, 'order_not_paid', 'Доставить можно только полностью оплаченный заказ');
    }
    if (await hasRefundInFlight(c, orderId)) {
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

/**
 * Блокирует заказ и проверяет, что этот пользователь может внести платёж сейчас; возвращает также
 * сколько уже оплачено и сколько осталось. Заказ можно оплачивать частями (несколькими платежами,
 * в том числе разными способами) до полной суммы.
 *
 * `requested` — запрошенная сумма платежа; по умолчанию весь остаток. Сумма больше остатка — 422
 * overpayment (переплата запрещена).
 */
async function lockPayableOrder(c: PoolClient, user: AuthUser, orderId: number, requested?: number) {
  // Оплатить заказ может только его владелец: для всех остальных (в том числе сотрудников
  // своего региона) заказ выглядит как несуществующий (404).
  const order = await lockOrder(c, user, orderId, 'own');
  if (order.status === 'paid' || order.status === 'delivered') {
    throw new HttpError(409, 'order_already_paid', 'Заказ уже оплачен');
  }
  if (order.status === 'cancelled') {
    throw new HttpError(409, 'order_cancelled', 'Заказ отменён, оплата невозможна');
  }
  if (await hasRefundInFlight(c, orderId)) {
    throw new HttpError(
      409,
      'cancellation_in_progress',
      'Отмена заказа не завершена (идут возвраты), оплата невозможна: повторите отмену',
    );
  }
  // Бизнес-правило: заказ на сумму меньше минимума (100 RUB / 2 USD / 2 EUR) оплатить нельзя.
  // Проверка выполняется до обращения к любому платёжному провайдеру; такой заказ можно только отменить.
  // Минимум относится к сумме заказа (после скидки), а не к отдельному платежу.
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

  const paid = await sumSucceededPayments(c, orderId);
  const remaining = order.total_kopecks - paid;
  if (remaining <= 0) {
    throw new HttpError(409, 'order_already_paid', 'Заказ уже оплачен полностью');
  }
  const amount = requested ?? remaining;
  if (amount > remaining) {
    throw new HttpError(
      422,
      'overpayment',
      `Переплата запрещена: сумма платежа ${formatMoney(amount, order.currency)} ` +
        `больше остатка к оплате ${formatMoney(remaining, order.currency)}`,
      { requestedKopecks: amount, remainingKopecks: remaining, currency: order.currency },
    );
  }
  return { order, paid, remaining, amount };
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

/** После успешного платежа: если сумма успешных платежей достигла суммы заказа — заказ оплачен. */
async function markPaidIfCovered(c: PoolClient, orderId: number, totalKopecks: number): Promise<void> {
  const paid = await sumSucceededPayments(c, orderId);
  if (paid >= totalKopecks) {
    await c.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
  }
}

/**
 * Платёж картой через (заглушку) платёжного шлюза на сумму `amountKopecks` (по умолчанию — весь остаток).
 * Оплачивать может только владелец заказа. Строка заказа заблокирована на время транзакции,
 * поэтому параллельные платежи и отмена того же заказа невозможны, а переплата исключена.
 * Отказ шлюза фиксируется в таблице payments, заказ остаётся как был.
 */
export async function payOrderByCard(
  user: AuthUser,
  orderId: number,
  card: CardDetails,
  amountKopecks?: number,
): Promise<PayResult> {
  const result = await withTransaction(async (c) => {
    const { order, amount } = await lockPayableOrder(c, user, orderId, amountKopecks);

    // Платёж проходит в валюте заказа и на запрошенную сумму (не на всю сумму заказа).
    const charge = await chargeCard({
      orderId,
      amountKopecks: amount,
      currency: order.currency,
      card,
    });
    const payment = await insertPayment(c, {
      orderId,
      method: 'card',
      amountKopecks: amount,
      currency: order.currency,
      ok: charge.success,
      cardLast4: card.number.slice(-4),
      gatewayReference: charge.success ? charge.reference : undefined,
      failureReason: charge.success ? undefined : charge.reason,
    });

    if (!charge.success) {
      return { ok: false as const, payment, message: charge.message };
    }
    await markPaidIfCovered(c, orderId, order.total_kopecks);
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
 * PayPal, шаг 1: создать PayPal-заказ на сумму `amountKopecks` (по умолчанию — весь остаток) и вернуть
 * ссылку, по которой покупатель подтверждает платёж. Повторный вызов аннулирует предыдущую
 * незавершённую PayPal-попытку по этому заказу.
 */
export async function startPayPalPayment(
  user: AuthUser,
  orderId: number,
  amountKopecks?: number,
): Promise<PayPalCheckout> {
  return withTransaction(async (c) => {
    const { order, amount } = await lockPayableOrder(c, user, orderId, amountKopecks);

    await c.query(
      `UPDATE paypal_checkouts SET status = 'voided' WHERE order_id = $1 AND status = 'created'`,
      [orderId],
    );

    const pp = await paypal.createOrder({
      amountKopecks: amount,
      currency: order.currency,
      referenceId: String(orderId),
    });
    const approve = pp.links.find((l) => l.rel === 'approve');
    if (!approve) throw new HttpError(502, 'paypal_error', 'PayPal не вернул ссылку для подтверждения');

    await c.query(
      `INSERT INTO paypal_checkouts (paypal_order_id, order_id, amount_kopecks, currency) VALUES ($1, $2, $3, $4)`,
      [pp.id, orderId, amount, order.currency],
    );
    return {
      paypalOrderId: pp.id,
      approvalUrl: approve.href,
      amountKopecks: amount,
      currency: order.currency,
    };
  });
}

/**
 * PayPal, шаг 2: после подтверждения покупателем списать деньги (capture) на сумму, с которой создан
 * PayPal-заказ, и засчитать платёж; если сумма платежей покрыла заказ — он оплачен.
 * Если покупатель ещё не подтвердил платёж — 409, попытку можно повторить позже.
 * Если за время ожидания остаток уменьшился (оплатили другим способом) и сумма PayPal-платежа
 * стала бы переплатой — 422 overpayment: начните PayPal-оплату заново на актуальную сумму.
 * Отказ PayPal фиксируется в payments, заказ остаётся как был.
 */
export async function capturePayPalPayment(
  user: AuthUser,
  orderId: number,
  paypalOrderId: string,
): Promise<PayResult> {
  const result = await withTransaction(async (c) => {
    const { order, remaining } = await lockPayableOrder(c, user, orderId);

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
    const amount: number = checkout.amount_kopecks;
    if (amount > remaining) {
      throw new HttpError(
        422,
        'overpayment',
        `Переплата запрещена: сумма PayPal-платежа ${formatMoney(amount, order.currency)} ` +
          `больше остатка к оплате ${formatMoney(remaining, order.currency)}; начните оплату PayPal заново`,
        { requestedKopecks: amount, remainingKopecks: remaining, currency: order.currency },
      );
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
          amountKopecks: amount,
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
    if (!cap || paidKopecks !== amount) {
      // Сумма или валюта не совпали с PayPal-заказом — не засчитываем оплату; откат транзакции.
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
      amountKopecks: amount,
      currency: order.currency,
      ok: true,
      gatewayReference: cap.id,
    });
    await markPaidIfCovered(c, orderId, order.total_kopecks);
    return { ok: true as const, payment };
  });

  if (!result.ok) return result;
  return { ok: true, payment: result.payment, order: await getOrder(user, orderId) };
}
