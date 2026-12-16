import { pool, withTransaction } from '../../db/pool';
import { Role } from '../auth/auth.service';
import { Currency } from '../../lib/currency';
import { HttpError } from '../../lib/errors';
import { parseRegion, Region } from '../../lib/regions';
import { notifyOrderCancelled } from '../notifications/notification.service';
import { calculateDiscount } from './pricing.service';
import type { PoolClient } from 'pg';
import {
  assertMinimumPaymentAmount,
  CardInput,
  charge,
  GatewayResult,
  PaymentDto,
  PaymentRecord,
  toPaymentDto,
} from '../payments/payment.service';
import { capturePayment, createPaymentIntent } from '../payments/paypal.service';
import { RefundDto, RefundRecord, refundByMethod, toRefundDto } from '../payments/refund.service';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

/** Действующий субъект: пользователь с его ролью и регионом. */
export interface Actor {
  id: number;
  role: Role;
  region: Region;
}

/** Адрес доставки, указываемый покупателем при оформлении заказа. */
export interface DeliveryAddress {
  region: Region;
  city: string;
  street: string;
  postalCode?: string;
}

/**
 * Разбор адреса доставки из запроса. Регион доставки заказа берётся
 * из адреса (deliveryAddress.region).
 */
export function parseDeliveryAddress(raw: unknown): DeliveryAddress {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HttpError(
      400,
      'Поле "deliveryAddress" должно быть объектом {region, city, street, postalCode?}',
    );
  }
  const obj = raw as Record<string, unknown>;
  const region = parseRegion(obj.region, 'deliveryAddress.region');
  const city = requireAddressField(obj, 'city', 100);
  const street = requireAddressField(obj, 'street', 200);
  const postalCode =
    obj.postalCode === undefined ? undefined : requireAddressField(obj, 'postalCode', 20);
  return postalCode === undefined ? { region, city, street } : { region, city, street, postalCode };
}

function requireAddressField(obj: Record<string, unknown>, field: string, max: number): string {
  const value = obj[field];
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max) {
    throw new HttpError(
      400,
      `Поле "deliveryAddress.${field}" должно быть непустой строкой до ${max} символов`,
    );
  }
  return value.trim();
}

/**
 * Менеджер и администратор работают только с заказами своего региона
 * (регион заказа = регион доставки). Поддержка заказы не оперирует.
 */
function isRegionOperator(actor: Actor): boolean {
  return actor.role === 'manager' || actor.role === 'admin';
}

/** Доступ на чтение/отмену: свой заказ или заказ своего региона (manager/admin). */
function canAccessOrder(actor: Actor, ownerUserId: number, deliveryRegion: Region): boolean {
  return ownerUserId === actor.id || (isRegionOperator(actor) && deliveryRegion === actor.region);
}

/** Оплата/доставка чужого заказа — только админ своего региона. */
function isAdminInRegion(actor: Actor, deliveryRegion: Region): boolean {
  return actor.role === 'admin' && deliveryRegion === actor.region;
}

export interface OrderRecord {
  id: number;
  user_id: number;
  status: OrderStatus;
  currency: Currency;
  total_minor: string;
  discount_minor: string;
  discount_percent: number;
  promo_code: string | null;
  delivery_region: Region;
  delivery_address: DeliveryAddress;
  created_at: Date;
  paid_at: Date | null;
  packing_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

export interface OrderItemRecord {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  unit_price_minor: string;
  quantity: number;
  refunded_quantity: number;
}

export interface OrderItemDto {
  productId: number;
  name: string;
  unitPriceMinor: number;
  quantity: number;
  refundedQuantity: number;
  totalMinor: number;
}

export interface OrderDto {
  id: number;
  userId: number;
  status: OrderStatus;
  currency: Currency;
  /** Сумма позиций до скидки (unitPriceMinor × quantity по всем позициям). */
  subtotalMinor: number;
  /** Скидка: сумма и процент (0, если скидки не было). */
  discountMinor: number;
  discountPercent: number;
  /** Применённый промокод (null, если не использовался). */
  promoCode: string | null;
  /** Сумма к оплате после скидки: subtotalMinor − discountMinor. */
  totalMinor: number;
  /** Сумма успешных платежей; остаток к оплате = totalMinor − paidMinor. */
  paidMinor: number;
  /** Регион доставки (из адреса, указанного при оформлении). */
  deliveryRegion: Region;
  /** Адрес доставки. */
  deliveryAddress: DeliveryAddress;
  createdAt: Date;
  paidAt: Date | null;
  packingStartedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  items: OrderItemDto[];
  refunds: RefundDto[];
}

export interface OrderPaymentResult {
  order: OrderDto;
  payment: PaymentDto;
}

/** Сумма успешных платежей по заказу (в транзакции — через тот же client). */
async function getSucceededSum(client: PoolClient, orderId: number): Promise<number> {
  const { rows } = await client.query<{ total: string }>(
    `SELECT coalesce(sum(amount_minor), 0)::text AS total
     FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  return Number(rows[0].total);
}

/**
 * После успешного платежа остаток заказа уменьшается; сессии PayPal с суммой
 * больше нового остатка нельзя захватить без переплаты — отменяем их.
 * При полном погашении заказа это отменяет вообще все активные сессии.
 */
async function voidOversizedPaypalSessions(
  client: PoolClient,
  orderId: number,
  remainingMinor: number,
): Promise<void> {
  await client.query(
    `UPDATE payments
     SET status = 'cancelled',
         message = 'Отменён: остаток заказа уменьшился после другого платежа',
         updated_at = now()
     WHERE order_id = $1
       AND method = 'paypal'
       AND status IN ('pending', 'approved')
       AND amount_minor > $2`,
    [orderId, remainingMinor],
  );
}

/** Заказ считается оплаченным, когда сумма успешных платежей не меньше суммы заказа. */
function isFullyPaid(totalMinor: number, paidMinor: number): boolean {
  return paidMinor >= totalMinor;
}

function toOrderDto(
  order: OrderRecord,
  items: OrderItemRecord[],
  refunds: RefundDto[],
  paidMinor: number,
): OrderDto {
  const itemDtos = items.map((item) => ({
    productId: item.product_id,
    name: item.product_name,
    unitPriceMinor: Number(item.unit_price_minor),
    quantity: item.quantity,
    refundedQuantity: item.refunded_quantity,
    totalMinor: Number(item.unit_price_minor) * item.quantity,
  }));
  return {
    id: order.id,
    userId: order.user_id,
    status: order.status,
    currency: order.currency,
    subtotalMinor: itemDtos.reduce((sum, item) => sum + item.totalMinor, 0),
    totalMinor: Number(order.total_minor),
    paidMinor,
    discountMinor: Number(order.discount_minor),
    discountPercent: order.discount_percent,
    promoCode: order.promo_code,
    deliveryRegion: order.delivery_region,
    deliveryAddress: order.delivery_address,
    createdAt: order.created_at,
    paidAt: order.paid_at,
    packingStartedAt: order.packing_started_at,
    deliveredAt: order.delivered_at,
    cancelledAt: order.cancelled_at,
    cancelReason: order.cancel_reason,
    items: itemDtos,
    refunds,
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
  const { rows: refundRows } = await pool.query<RefundRecord>(
    'SELECT * FROM refunds WHERE order_id = $1 ORDER BY id',
    [orderId],
  );
  const { rows: paidRows } = await pool.query<{ total: string }>(
    `SELECT coalesce(sum(amount_minor), 0)::text AS total
     FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
    [orderId],
  );
  return toOrderDto(order, itemRows, refundRows.map(toRefundDto), Number(paidRows[0].total));
}

/** Оформление заказа из корзины: списание остатков, скидка, адрес доставки
 *  и очистка корзины атомарно. Регион заказа берётся из адреса доставки. */
export async function checkout(
  userId: number,
  options: { promoCode?: string | null; deliveryAddress: DeliveryAddress },
): Promise<OrderDto> {
  const orderId = await withTransaction(async (client) => {
    // Блокируем строки товаров, участвующих в корзине, чтобы параллельные
    // заказы не списали один и тот же остаток.
    const { rows: cartRows } = await client.query<{
      product_id: number;
      quantity: number;
      name: string;
      currency: Currency;
      price_minor: string;
      stock: number;
    }>(
      `SELECT ci.product_id, ci.quantity, p.name, p.currency, p.price_minor, p.stock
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

    // Заказ живёт в одной валюте; корзина это гарантирует, но проверяем
    // защиту от гонок со сменой валюты товара администратором.
    const currencies = [...new Set(cartRows.map((row) => row.currency))];
    if (currencies.length > 1) {
      throw new HttpError(409, 'В одном заказе нельзя смешивать товары в разных валютах', {
        currencies,
      });
    }
    const currency = currencies[0];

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

    const subtotalMinor = cartRows.reduce(
      (sum, row) => sum + Number(row.price_minor) * row.quantity,
      0,
    );

    // Скидка: объёмная (сумма > 5000 ₽ в эквиваленте) и/или промокод;
    // не складываются, применяется большая, cap 50%. Неизвестный промокод
    // отклоняет оформление заказа (до создания записи в БД).
    const discount = calculateDiscount({
      subtotalMinor,
      currency,
      promoCode: options.promoCode ?? null,
    });

    const { rows: orderRows } = await client.query<OrderRecord>(
      `INSERT INTO orders (user_id, currency, total_minor, discount_minor, discount_percent, promo_code, delivery_region, delivery_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        userId,
        currency,
        discount.totalMinor,
        discount.discountMinor,
        discount.discountPercent,
        discount.promoCode,
        options.deliveryAddress.region,
        JSON.stringify(options.deliveryAddress),
      ],
    );
    const order = orderRows[0];

    for (const item of cartRows) {
      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price_minor, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.product_id, item.name, item.price_minor, item.quantity],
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
/**
 * Оплата картой, в том числе частичная. Сумма платежа передаётся опционально:
 * по умолчанию покрывается весь остаток. Заказ считается оплаченным, когда
 * сумма успешных платежей достигает суммы заказа; переплата запрещена.
 * Строка заказа блокируется FOR UPDATE на время вызова заглушки.
 */
export async function payOrder(
  orderId: number,
  actor: Actor,
  card: CardInput,
  amountMinor: number | null,
): Promise<OrderPaymentResult> {
  const { payment } = await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (order.user_id !== actor.id && !isAdminInRegion(actor, order.delivery_region)) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status !== 'pending_payment') {
      throw new HttpError(409, `Заказ уже в статусе "${order.status}", оплата невозможна`);
    }

    const totalMinor = Number(order.total_minor);
    // Бизнес-правило: минимальная сумма относится к заказу (после скидки).
    assertMinimumPaymentAmount(totalMinor, order.currency);

    const paidMinor = await getSucceededSum(client, orderId);
    const remainingMinor = totalMinor - paidMinor;
    if (remainingMinor <= 0) {
      throw new HttpError(409, 'Заказ уже полностью оплачен');
    }

    // По умолчанию платёж закрывает весь остаток; иначе — частичный платёж.
    const amount = amountMinor ?? remainingMinor;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new HttpError(400, 'Сумма платежа должна быть целым числом больше 0');
    }
    if (amount > remainingMinor) {
      throw new HttpError(422, 'Переплата запрещена: сумма платежа больше остатка к оплате', {
        requestedMinor: amount,
        remainingMinor,
        currency: order.currency,
      });
    }
    // Минимум действует и на частичный платёж; исключение — последний платёж
    // на точный остаток (иначе заказ с малым «хвостом» невозможно закрыть).
    if (amount < remainingMinor) {
      assertMinimumPaymentAmount(amount, order.currency);
    }

    const gatewayResult: GatewayResult = charge(amount, card);

    const { rows: paymentRows } = await client.query<PaymentRecord>(
      `INSERT INTO payments (order_id, method, currency, amount_minor, status, card_last4, transaction_id, message)
       VALUES ($1, 'card', $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        orderId,
        order.currency,
        amount,
        gatewayResult.status,
        card.number.replace(/\D/g, '').slice(-4),
        gatewayResult.transactionId,
        gatewayResult.message,
      ],
    );
    const payment = toPaymentDto(paymentRows[0]);

    if (gatewayResult.status === 'succeeded') {
      const newPaidMinor = paidMinor + amount;
      if (isFullyPaid(totalMinor, newPaidMinor)) {
        await client.query(
          `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`,
          [orderId],
        );
      }
      // Сессии PayPal, которые теперь нельзя захватить без переплаты.
      await voidOversizedPaypalSessions(client, orderId, totalMinor - newPaidMinor);
    }

    return { payment };
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return { order: await loadOrder(orderId), payment };
}

/**
 * Отмена заказа. Правила:
 *  - отмена возможна только пока сборка не начата (packing_started_at = null);
 *  - возвращаются ВСЕ успешные платежи (заказ может быть оплачен и частично,
 *    в т.ч. разными способами) — каждый через своего провайдера;
 *  - остатки возвращаются на склад;
 *  - после начала сборки и у доставленных заказов отмена запрещена;
 *  - отменённый заказ нельзя отменить повторно.
 * Причина отмены обязательна: сохраняется в заказе, попадает в каждый refund
 * и в уведомление покупателю (заглушка).
 */
export async function cancelOrder(
  orderId: number,
  actor: Actor,
  reason: string,
): Promise<OrderDto> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (!canAccessOrder(actor, order.user_id, order.delivery_region)) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status === 'delivered') {
      throw new HttpError(409, 'Доставленный заказ нельзя отменить');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'Заказ уже отменён');
    }
    if (order.packing_started_at !== null) {
      throw new HttpError(
        409,
        'Сборка заказа уже начата — отменить его больше нельзя ни покупателю, ни администратору',
      );
    }

    // Возврату подлежат все успешные платежи, независимо от статуса заказа
    // (частично оплаченный заказ тоже возвращается деньгами).
    const { rows: succeededPayments } = await client.query<PaymentRecord>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id`,
      [orderId],
    );
    if (order.status === 'paid' && succeededPayments.length === 0) {
      // Инвариант: оплаченный заказ без успешных платежей невозможен.
      throw new HttpError(500, 'У оплаченного заказа не найдено успешных платежей');
    }
    for (const payment of succeededPayments) {
      if (!payment.transaction_id) {
        throw new HttpError(500, 'У платежа отсутствует идентификатор транзакции');
      }
      // Возврат тому же провайдеру, которым был сделан этот платёж.
      const result = refundByMethod(
        payment.method,
        payment.transaction_id,
        Number(payment.amount_minor),
      );
      await client.query(
        `INSERT INTO refunds (order_id, payment_id, method, currency, amount_minor, status, transaction_id, message, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          orderId,
          payment.id,
          payment.method,
          order.currency,
          payment.amount_minor,
          result.status,
          result.transactionId,
          result.message,
          reason,
        ],
      );
      if (result.status === 'failed') {
        // Полный откат: заказ и платежи останутся как были, деньги не «потеряются».
        throw new HttpError(502, `Шлюз отклонил возврат средств: ${result.message}`);
      }
    }

    await client.query(
      `UPDATE orders
       SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2
       WHERE id = $1`,
      [orderId, reason],
    );
    // Возвращаем зарезервированные остатки на склад одним запросом.
    await client.query(
      `UPDATE products p
       SET stock = p.stock + oi.quantity
       FROM order_items oi
       WHERE oi.order_id = $1 AND p.id = oi.product_id`,
      [orderId],
    );
    // Незавершённые сессии PayPal вместе с заказом отменяются.
    await client.query(
      `UPDATE payments
       SET status = 'cancelled',
           message = 'Отменён вместе с заказом',
           updated_at = now()
       WHERE order_id = $1 AND method = 'paypal' AND status IN ('pending', 'approved')`,
      [orderId],
    );
  });

  const order = await loadOrder(orderId);
  // Уведомление — после фиксации транзакции; сбой отправки не откатывает отмену.
  const refundSummary =
    order.refunds.length > 0
      ? {
          amountMinor: order.refunds.reduce((sum, refund) => sum + refund.amountMinor, 0),
          currency: order.currency,
          methods: [...new Set(order.refunds.map((refund) => refund.method))],
        }
      : null;
  await notifyOrderCancelled({
    userId: order.userId,
    orderId,
    reason,
    refund: refundSummary,
  }).catch((error) => console.error('Не удалось отправить уведомление:', error));
  return order;
}

/** Разбор позиций частичного возврата из запроса; дубликаты позиций суммируются. */
export interface RefundItemInput {
  orderItemId: number;
  quantity: number;
}

export function parseRefundItems(raw: unknown): RefundItemInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, 'Поле "items" должно быть непустым массивом {orderItemId, quantity}');
  }
  const merged = new Map<number, number>();
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new HttpError(400, 'Каждый элемент "items" должен быть объектом {orderItemId, quantity}');
    }
    const obj = entry as Record<string, unknown>;
    const orderItemId = Number(obj.orderItemId);
    const quantity = Number(obj.quantity);
    if (!Number.isInteger(orderItemId) || orderItemId <= 0) {
      throw new HttpError(400, 'Поле "orderItemId" должно быть целым числом больше 0');
    }
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100000) {
      throw new HttpError(400, 'Поле "quantity" должно быть целым числом от 1 до 100000');
    }
    merged.set(orderItemId, (merged.get(orderItemId) ?? 0) + quantity);
  }
  return [...merged.entries()].map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
}

/**
 * Частичный возврат денег за позиции заказа, без отмены заказа.
 *  - доступно менеджеру и администратору региона заказа (поддержке — нет);
 *  - заказ должен быть оплачен (paid) или доставлен (delivered);
 *  - сумма возврата считается по возвращаемым позициям пропорционально
 *    с учётом скидки заказа: refund = gross × total / subtotal (округление вниз);
 *  - суммарно возвраты не могут превышать оплаченную и ещё не возвращённую часть;
 *  - возврат распределяется по успешным платежам (FIFO): на каждый платёж —
 *    свой refund через его провайдера; состав позиций пишется в refund_items
 *    первого платёжного возврата операции;
 *  - возвращённые позиции возвращаются на склад (refunded_quantity растёт).
 */
export async function refundOrderItems(
  orderId: number,
  actor: Actor,
  items: RefundItemInput[],
  reason: string,
): Promise<OrderDto> {
  let refundAmountMinor = 0;
  await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = orderRows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (!isRegionOperator(actor) || order.delivery_region !== actor.region) {
      throw new HttpError(
        403,
        'Возврат может оформить только менеджер или администратор региона этого заказа',
      );
    }
    if (order.status === 'pending_payment') {
      throw new HttpError(409, 'Заказ ещё не оплачен — возвращать нечего');
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'Заказ отменён — все его платежи уже возвращены');
    }

    // Блокируем все позиции заказа: защищает refunded_quantity от гонок
    // между параллельными возвратами.
    const { rows: allItems } = await client.query<OrderItemRecord>(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id FOR UPDATE',
      [orderId],
    );
    const itemsById = new Map(allItems.map((item) => [Number(item.id), item]));

    const subtotalMinor = allItems.reduce(
      (sum, item) => sum + Number(item.unit_price_minor) * item.quantity,
      0,
    );

    // Валидация позиций: принадлежность заказу и доступное к возврату количество.
    let grossMinor = 0;
    for (const requested of items) {
      const item = itemsById.get(requested.orderItemId);
      if (!item) {
        throw new HttpError(400, `Позиция ${requested.orderItemId} не принадлежит этому заказу`, {
          orderItemId: requested.orderItemId,
        });
      }
      const refundableQuantity = item.quantity - item.refunded_quantity;
      if (requested.quantity > refundableQuantity) {
        throw new HttpError(
          409,
          `Позицию "${item.product_name}" нельзя вернуть в количестве ${requested.quantity}: куплено ${item.quantity}, уже возвращено ${item.refunded_quantity}`,
          {
            orderItemId: requested.orderItemId,
            purchased: item.quantity,
            alreadyRefunded: item.refunded_quantity,
          },
        );
      }
      grossMinor += Number(item.unit_price_minor) * requested.quantity;
    }

    // Сумма возврата: доля позиций в итоговой сумме заказа (с учётом скидки).
    const totalMinor = Number(order.total_minor);
    refundAmountMinor =
      subtotalMinor === 0 ? 0 : Math.floor((grossMinor * totalMinor) / subtotalMinor);
    if (refundAmountMinor <= 0) {
      throw new HttpError(422, 'Сумма возврата должна быть больше 0');
    }

    // Возвраты в сумме не могут превышать оплаченную и ещё не возвращённую часть.
    const paidMinor = await getSucceededSum(client, orderId);
    const { rows: refundedRows } = await client.query<{ total: string }>(
      `SELECT coalesce(sum(amount_minor), 0)::text AS total
       FROM refunds WHERE order_id = $1 AND status = 'succeeded'`,
      [orderId],
    );
    const refundedTotalMinor = Number(refundedRows[0].total);
    const refundableMinor = paidMinor - refundedTotalMinor;
    if (refundAmountMinor > refundableMinor) {
      throw new HttpError(
        422,
        'Сумма возврата превышает оплаченную и ещё не возвращённую часть заказа',
        {
          requestedMinor: refundAmountMinor,
          refundableMinor,
          paidMinor,
          currency: order.currency,
        },
      );
    }

    // Распределение по успешным платежам (FIFO): каждый платёж возвращаем
    // через его провайдера, в пределах уже возвращённого по нему.
    const { rows: succeededPayments } = await client.query<PaymentRecord>(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id FOR UPDATE`,
      [orderId],
    );
    const { rows: allocRows } = await client.query<{ payment_id: number; total: string }>(
      `SELECT payment_id, sum(amount_minor)::text AS total
       FROM refunds WHERE order_id = $1 AND status = 'succeeded' GROUP BY payment_id`,
      [orderId],
    );
    const refundedByPayment = new Map<string, number>();
    for (const row of allocRows) {
      refundedByPayment.set(String(row.payment_id), Number(row.total));
    }

    let left = refundAmountMinor;
    let primaryRefundId: number | null = null;
    for (const payment of succeededPayments) {
      if (left <= 0) break;
      if (!payment.transaction_id) {
        throw new HttpError(500, 'У платежа отсутствует идентификатор транзакции');
      }
      const available = Number(payment.amount_minor) - (refundedByPayment.get(String(payment.id)) ?? 0);
      if (available <= 0) continue;
      const take = Math.min(available, left);

      const result = refundByMethod(payment.method, payment.transaction_id, take);
      if (result.status === 'failed') {
        throw new HttpError(502, `Шлюз отклонил возврат средств: ${result.message}`);
      }
      const { rows: refundRows } = await client.query<{ id: number }>(
        `INSERT INTO refunds (order_id, payment_id, method, currency, amount_minor, status, transaction_id, message, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          orderId,
          payment.id,
          payment.method,
          order.currency,
          take,
          result.status,
          result.transactionId,
          result.message,
          reason,
        ],
      );
      if (primaryRefundId === null) {
        primaryRefundId = refundRows[0].id;
      }
      left -= take;
    }
    if (left > 0) {
      // Инвариант: оплаченной суммы должно хватать (проверено выше).
      throw new HttpError(500, 'Не удалось распределить возврат по платежам заказа');
    }

    // Состав позиций возврата — в refund_items первого платёжного возврата.
    if (primaryRefundId !== null) {
      for (const requested of items) {
        await client.query(
          `INSERT INTO refund_items (refund_id, order_item_id, quantity) VALUES ($1, $2, $3)`,
          [primaryRefundId, requested.orderItemId, requested.quantity],
        );
      }
    }

    // Возвращённые позиции: отмечаем и возвращаем на склад.
    for (const requested of items) {
      const item = itemsById.get(requested.orderItemId)!;
      await client.query(
        'UPDATE order_items SET refunded_quantity = refunded_quantity + $1 WHERE id = $2',
        [requested.quantity, requested.orderItemId],
      );
      await client.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [
        requested.quantity,
        item.product_id,
      ]);
    }
  });

  const order = await loadOrder(orderId);
  // Уведомление — после фиксации транзакции; сбой отправки не откатывает возврат.
  await notifyOrderRefunded({
    userId: order.userId,
    orderId,
    amountMinor: refundAmountMinor,
    currency: order.currency,
    reason,
  }).catch((error) => console.error('Не удалось отправить уведомление:', error));
  return order;
}

/**
 * Начало сборки заказа (manager или admin). Признак «сборка начата» —
 * packing_started_at. Разрешено для неоплаченных и оплаченных заказов
 * (но не для отменённых и доставленных). После начала сборки отменить
 * заказ нельзя ни покупателю, ни администратору.
 */
export async function startPacking(orderId: number, actor: Actor): Promise<OrderDto> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (!isRegionOperator(actor) || order.delivery_region !== actor.region) {
      throw new HttpError(
        403,
        'Начать сборку может только менеджер или администратор региона этого заказа',
      );
    }
    if (order.status === 'cancelled') {
      throw new HttpError(409, 'Заказ отменён — сборка невозможна');
    }
    if (order.status === 'delivered') {
      throw new HttpError(409, 'Заказ уже доставлен');
    }
    if (order.packing_started_at !== null) {
      throw new HttpError(409, 'Сборка этого заказа уже начата');
    }
    await client.query(
      'UPDATE orders SET packing_started_at = now() WHERE id = $1',
      [orderId],
    );
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return loadOrder(orderId);
}

/** Перевод оплаченного заказа в статус delivered (только администратор). */
export async function markOrderDelivered(
  orderId: number,
  actor: Actor,
): Promise<OrderDto> {
  await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (!isAdminInRegion(actor, order.delivery_region)) {
      throw new HttpError(
        403,
        'Отметить доставку может только администратор региона этого заказа',
      );
    }
    if (order.status !== 'paid') {
      throw new HttpError(
        409,
        `Доставить можно только оплаченный заказ (текущий статус: "${order.status}")`,
      );
    }
    await client.query(
      `UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`,
      [orderId],
    );
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return loadOrder(orderId);
}

/**
 * PayPal: шаг 1 (create). Создаёт сессию платежа на «стороне PayPal» и
 * возвращает ссылку для подтверждения. Сумма сессии передаётся опционально:
 * по умолчанию — весь остаток к оплате (частичная оплата через PayPal
 * возможна последовательными сессиями). Деньги пока не списаны.
 */
export async function createPaypalPayment(
  orderId: number,
  actor: Actor,
  amountMinor: number | null,
): Promise<{ payment: PaymentDto; approvalUrl: string }> {
  const intent = await withTransaction(async (client) => {
    const { rows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = rows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (order.user_id !== actor.id && !isAdminInRegion(actor, order.delivery_region)) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status !== 'pending_payment') {
      throw new HttpError(409, `Заказ уже в статусе "${order.status}", оплата невозможна`);
    }

    const totalMinor = Number(order.total_minor);
    assertMinimumPaymentAmount(totalMinor, order.currency);
    const paidMinor = await getSucceededSum(client, orderId);
    const remainingMinor = totalMinor - paidMinor;
    if (remainingMinor <= 0) {
      throw new HttpError(409, 'Заказ уже полностью оплачен');
    }

    const amount = amountMinor ?? remainingMinor;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new HttpError(400, 'Сумма платежа должна быть целым числом больше 0');
    }
    if (amount > remainingMinor) {
      throw new HttpError(422, 'Переплата запрещена: сумма платежа больше остатка к оплате', {
        requestedMinor: amount,
        remainingMinor,
        currency: order.currency,
      });
    }
    if (amount < remainingMinor) {
      assertMinimumPaymentAmount(amount, order.currency);
    }

    // Новая сессия замещает предыдущие незавершённые (approved-сессию тоже
    // считаем незавершённой, пока не выполнен capture).
    await client.query(
      `UPDATE payments
       SET status = 'cancelled',
           message = 'Отменён: создан новый платёж PayPal',
           updated_at = now()
       WHERE order_id = $1 AND method = 'paypal' AND status IN ('pending', 'approved')`,
      [orderId],
    );

    const created = createPaymentIntent(amount);
    const { rows: paymentRows } = await client.query<PaymentRecord>(
      `INSERT INTO payments
           (order_id, method, currency, amount_minor, status, transaction_id, approval_token, message)
       VALUES ($1, 'paypal', $2, $3, 'pending', $4, $5, 'Ожидает подтверждения покупателем на стороне PayPal')
       RETURNING *`,
      [orderId, order.currency, amount, created.paymentId, created.approvalToken],
    );
    return { payment: toPaymentDto(paymentRows[0]), approvalToken: created.approvalToken };
  });

  return {
    payment: intent.payment,
    // Относительная ссылка: клиент добавляет хост сам.
    approvalUrl: `/api/paypal/mock/${intent.approvalToken}`,
  };
}

/** PayPal: просмотр платежа по токену (для «страницы PayPal» до решения покупателя). */
export async function getPaypalPaymentByToken(token: string): Promise<PaymentDto> {
  const { rows } = await pool.query<PaymentRecord>(
    `SELECT * FROM payments WHERE approval_token = $1 AND method = 'paypal'`,
    [token],
  );
  if (!rows[0]) throw new HttpError(404, 'Платёж PayPal не найден');
  return toPaymentDto(rows[0]);
}

/**
 * PayPal: шаг 2 (approval). Вызывается «страницей PayPal», когда покупатель
 * подтвердил или отклонил платёж. Идемпотентна по токену.
 */
export async function resolvePaypalApproval(
  token: string,
  decision: 'approve' | 'cancel',
): Promise<PaymentDto> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<PaymentRecord>(
      `SELECT * FROM payments WHERE approval_token = $1 AND method = 'paypal' FOR UPDATE`,
      [token],
    );
    const payment = rows[0];
    if (!payment) throw new HttpError(404, 'Платёж PayPal не найден');

    // Идемпотентность: повторные решения не меняют уже финальный статус.
    if (payment.status === 'approved' || payment.status === 'cancelled') {
      return toPaymentDto(payment);
    }
    if (payment.status !== 'pending') {
      throw new HttpError(409, `Платёж уже в статусе "${payment.status}"`);
    }

    const { rows: orderRows } = await client.query<{ status: OrderStatus }>(
      'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
      [payment.order_id],
    );
    const order = orderRows[0];
    if (!order || order.status !== 'pending_payment') {
      await client.query(
        `UPDATE payments
         SET status = 'cancelled', message = 'Отменён: заказ недоступен для оплаты', updated_at = now()
         WHERE id = $1`,
        [payment.id],
      );
      throw new HttpError(409, 'Заказ недоступен для оплаты');
    }

    const newStatus = decision === 'approve' ? 'approved' : 'cancelled';
    const message =
      decision === 'approve'
        ? 'Подтверждён покупателем, ожидает capture'
        : 'Покупатель отменил платёж на стороне PayPal';
    const { rows: updatedRows } = await client.query<PaymentRecord>(
      `UPDATE payments SET status = $2, message = $3, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [payment.id, newStatus, message],
    );
    return toPaymentDto(updatedRows[0]);
  });
}

/**
 * PayPal: шаг 3 (capture). Завершает подтверждённый платёж: списание у шлюза,
 * запись результата и перевод заказа в paid.
 */
export async function capturePaypalPayment(
  orderId: number,
  actor: Actor,
): Promise<OrderPaymentResult> {
  const { payment } = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query<OrderRecord>(
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const order = orderRows[0];
    if (!order) throw new HttpError(404, 'Заказ не найден');
    if (order.user_id !== actor.id && !isAdminInRegion(actor, order.delivery_region)) {
      throw new HttpError(403, 'Нет доступа к этому заказу');
    }
    if (order.status !== 'pending_payment') {
      throw new HttpError(409, `Заказ уже в статусе "${order.status}", оплата невозможна`);
    }
    const totalMinor = Number(order.total_minor);
    assertMinimumPaymentAmount(totalMinor, order.currency);
    const paidMinor = await getSucceededSum(client, orderId);
    const remainingMinor = totalMinor - paidMinor;
    if (remainingMinor <= 0) {
      throw new HttpError(409, 'Заказ уже полностью оплачен');
    }

    const { rows: sessionRows } = await client.query<PaymentRecord>(
      `SELECT * FROM payments
       WHERE order_id = $1 AND method = 'paypal' AND status IN ('pending', 'approved')
       ORDER BY id DESC FOR UPDATE`,
      [orderId],
    );
    const session = sessionRows[0];
    if (!session) {
      throw new HttpError(
        409,
        'Активная сессия PayPal не найдена — сначала создайте платёж: POST /api/orders/:id/paypal',
      );
    }
    if (session.status === 'pending') {
      throw new HttpError(
        409,
        'Платёж ещё не подтверждён покупателем на стороне PayPal (шаг approval)',
      );
    }
    if (Number(session.amount_minor) > remainingMinor) {
      throw new HttpError(
        409,
        'Сумма сессии превышает остаток к оплате — заказ частично оплачен другим способом; создайте новую сессию',
        {
          sessionAmountMinor: Number(session.amount_minor),
          remainingMinor,
          currency: order.currency,
        },
      );
    }

    const capture = capturePayment(Number(session.amount_minor));
    const { rows: updatedRows } = await client.query<PaymentRecord>(
      `UPDATE payments SET status = $2, message = $3, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [session.id, capture.status, capture.message],
    );

    if (capture.status === 'succeeded') {
      const newPaidMinor = paidMinor + Number(session.amount_minor);
      if (isFullyPaid(totalMinor, newPaidMinor)) {
        await client.query(
          `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`,
          [orderId],
        );
      }
      // Прочие активные сессии, которые теперь нельзя захватить без переплаты.
      await voidOversizedPaypalSessions(client, orderId, totalMinor - newPaidMinor);
    }
    return { payment: toPaymentDto(updatedRows[0]) };
  });
  // Заказ читаем уже после фиксации транзакции (см. комментарий в checkout).
  return { order: await loadOrder(orderId), payment };
}

export async function listOrders(opts: {
  /** null — заказы не ограничены пользователем (для сотрудников региона). */
  userId: number | null;
  /** Регион сотрудника (manager/admin); null — без регионального фильтра. */
  region: Region | null;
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
  if (opts.region !== null) {
    params.push(opts.region);
    conditions.push(`o.delivery_region = $${params.length}`);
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
  const { rows: refundRows } = await pool.query<RefundRecord>(
    `SELECT * FROM refunds WHERE order_id = ANY($1::bigint[]) ORDER BY id`,
    [ids],
  );
  const { rows: paidRows } = await pool.query<{ order_id: number; total: string }>(
    `SELECT order_id, sum(amount_minor)::text AS total
     FROM payments
     WHERE status = 'succeeded' AND order_id = ANY($1::bigint[])
     GROUP BY order_id`,
    [ids],
  );

  // Ключи — строки: BIGINT-колонки pg возвращает как строки, важна согласованность.
  const itemsByOrder = new Map<string, OrderItemRecord[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(String(item.order_id)) ?? [];
    list.push(item);
    itemsByOrder.set(String(item.order_id), list);
  }
  const refundsByOrder = new Map<string, RefundDto[]>();
  for (const refund of refundRows) {
    const list = refundsByOrder.get(String(refund.order_id)) ?? [];
    list.push(toRefundDto(refund));
    refundsByOrder.set(String(refund.order_id), list);
  }
  const paidByOrder = new Map<string, number>();
  for (const row of paidRows) {
    paidByOrder.set(String(row.order_id), Number(row.total));
  }

  return {
    items: orderRows.map((order) =>
      toOrderDto(
        order,
        itemsByOrder.get(String(order.id)) ?? [],
        refundsByOrder.get(String(order.id)) ?? [],
        paidByOrder.get(String(order.id)) ?? 0,
      ),
    ),
    total: Number(countRows[0].total),
  };
}

export async function getOrderForActor(
  orderId: number,
  actor: Actor,
): Promise<OrderDto> {
  const order = await loadOrder(orderId);
  if (!canAccessOrder(actor, order.userId, order.deliveryRegion)) {
    throw new HttpError(403, 'Нет доступа к этому заказу');
  }
  return order;
}
