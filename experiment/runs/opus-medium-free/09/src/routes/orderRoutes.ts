import { randomUUID } from 'crypto';
import { Router } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, withTransaction } from '../db';
import { asyncHandler, badRequest, conflict, forbidden, HttpError, notFound } from '../errors';
import { AuthedRequest, AuthUser, can, canInRegion, requireAuth, requirePermission } from '../auth';
import { paymentGateway } from '../paymentGateway';
import { dispatchSoon, enqueueNotification } from '../notifications';
import { PayPalApiError, paypalClient } from '../paypalGateway';
import { calculateOrderPricing, normalizePromoCode, PROMO_CODES } from '../pricing';
import { Currency, decimalStringToMinor, formatMoney, MIN_PAYABLE_AMOUNT, minorToDecimalString } from '../currency';

const router = Router();
router.use(requireAuth);

const orderIdParam = z.coerce.number().int().positive();

const listQuery = z.object({
  status: z.enum(['pending_payment', 'paid', 'delivered', 'cancelling', 'cancelled']).optional(),
  userId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const cardSchema = z.object({
  number: z.string().transform((s) => s.replace(/[\s-]/g, '')).pipe(z.string().regex(/^\d{12,19}$/)),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().regex(/^\d{3,4}$/),
  holder: z.string().max(100).optional(),
});

// Способ оплаты выбирает покупатель. Без поля method и с полем card — оплата картой
// (обратная совместимость с прежним форматом запроса).
// amountKopecks — сумма этого платежа (частичная оплата); по умолчанию — весь остаток.
const amountSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional();

const paySchema = z.preprocess(
  (body) =>
    body && typeof body === 'object' && !('method' in body) && 'card' in body ? { ...body, method: 'card' } : body,
  z.discriminatedUnion('method', [
    z.object({ method: z.literal('card'), card: cardSchema, amountKopecks: amountSchema }),
    z.object({
      method: z.literal('paypal'),
      amountKopecks: amountSchema,
      returnUrl: z.string().url().max(2000).optional(),
      cancelUrl: z.string().url().max(2000).optional(),
    }),
  ]),
);

type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelling' | 'cancelled';

interface OrderRow {
  id: number;
  userId: number;
  status: OrderStatus;
  /** Сумма позиций («цена × количество») в минимальных единицах валюты заказа. */
  subtotalKopecks: number;
  discountKopecks: number;
  discountType: 'volume' | 'promo' | null;
  discountPercent: number | null;
  promoCode: string | null;
  /** Сумма к оплате после скидки: с ней работают оплата, возврат и минимальная сумма. */
  totalKopecks: number;
  /** Сумма успешных платежей. */
  paidKopecks: number;
  /** Сумма ожидающих платежей (начатые PayPal-оплаты) — зарезервирована. */
  pendingKopecks: number;
  /** Сколько ещё можно оплатить: total − paid − pending. */
  remainingKopecks: number;
  currency: Currency;
  createdAt: Date;
  paidAt: Date | null;
  deliveredAt: Date | null;
  assemblyStartedAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  deliveryAddress: Record<string, string> | null;
  deliveryRegion: string | null;
}

const SELECT_ORDER = `
  SELECT id, user_id AS "userId", status,
         subtotal_kopecks AS "subtotalKopecks", discount_kopecks AS "discountKopecks",
         discount_type AS "discountType", discount_percent AS "discountPercent", promo_code AS "promoCode",
         total_kopecks AS "totalKopecks", currency,
         created_at AS "createdAt", paid_at AS "paidAt", delivered_at AS "deliveredAt",
         assembly_started_at AS "assemblyStartedAt",
         cancelled_at AS "cancelledAt", cancellation_reason AS "cancellationReason",
         delivery_address AS "deliveryAddress", delivery_region AS "deliveryRegion",
         s.paid AS "paidKopecks", s.pending AS "pendingKopecks",
         total_kopecks - s.paid - s.pending AS "remainingKopecks"
  FROM orders
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(amount_kopecks) FILTER (WHERE status = 'succeeded'), 0)::bigint AS paid,
           COALESCE(SUM(amount_kopecks) FILTER (WHERE status = 'pending'), 0)::bigint AS pending
    FROM payments WHERE payments.order_id = orders.id
  ) s`;

async function attachItems(db: Pick<PoolClient, 'query'>, orders: OrderRow[]) {
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const items = await db.query<{
    orderId: number;
    productId: number;
    productName: string;
    unitPriceKopecks: number;
    quantity: number;
  }>(
    `SELECT order_id AS "orderId", product_id AS "productId", product_name AS "productName",
            unit_price_kopecks AS "unitPriceKopecks", quantity
     FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY order_id, product_id`,
    [ids],
  );
  return orders.map((o) => ({
    ...o,
    items: items.rows
      .filter((i) => i.orderId === o.id)
      .map(({ orderId: _orderId, ...rest }) => ({ ...rest, lineTotalKopecks: rest.unitPriceKopecks * rest.quantity })),
  }));
}

/** Может ли пользователь видеть заказ: владелец или сотрудник с orders:read:region в регионе доставки. */
function canReadOrder(user: AuthUser, order: Pick<OrderRow, 'userId' | 'deliveryRegion'>): boolean {
  return order.userId === user.id || canInRegion(user, 'orders:read:region', order.deliveryRegion);
}

/**
 * Загружает заказ под блокировкой строки. Доступ: владелец или сотрудник с разрешением
 * staffPermission в регионе доставки заказа. Заказ, который пользователю не виден (чужой,
 * другого региона), неотличим от несуществующего (404); видимый, но без права на действие — 403.
 */
async function lockOrderForUser(
  client: PoolClient,
  orderId: number,
  user: AuthUser,
  staffPermission: 'orders:cancel:region' | 'orders:deliver' | 'orders:assemble',
): Promise<OrderRow> {
  // OF orders: блокируем только строку заказа (подзапрос по платежам агрегатный).
  // Все изменения платежей заказа идут под этой блокировкой, поэтому суммы консистентны.
  const result = await client.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1 FOR UPDATE OF orders`, [orderId]);
  const order = result.rows[0];
  const isOwner = order?.userId === user.id;
  const staffAllowed = order ? canInRegion(user, staffPermission, order.deliveryRegion) : false;
  if (!order || !(isOwner || staffAllowed || canReadOrder(user, order))) throw notFound('Order not found');
  if (!isOwner && !staffAllowed) throw forbidden();
  return order;
}

/**
 * Оформление заказа из корзины. В одной транзакции:
 * блокируем пользователя (защита от двойного оформления), блокируем товары в порядке id
 * (защита от дедлоков), проверяем остатки, списываем их, создаём заказ, очищаем корзину.
 * Тело: {deliveryAddress, promoCode?}. Сумма к оплате (totalKopecks) считается со скидкой, см. src/pricing.ts.
 * Регион доставки заказа берётся из адреса доставки (deliveryAddress.region — код из справочника regions).
 */
const deliveryAddressSchema = z
  .object({
    region: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/),
    city: z.string().trim().min(1).max(100),
    street: z.string().trim().min(1).max(200),
    house: z.string().trim().min(1).max(20),
    apartment: z.string().trim().max(20).optional(),
    postalCode: z.string().trim().max(20).optional(),
    recipientName: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(30).optional(),
    comment: z.string().trim().max(500).optional(),
  })
  .strict();

const checkoutSchema = z.object({
  deliveryAddress: deliveryAddressSchema,
  promoCode: z.string().max(50).optional(),
});

router.post(
  '/',
  requirePermission('shop:buy'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const userId = req.user.id;
    const { promoCode, deliveryAddress } = checkoutSchema.parse(req.body ?? {});
    const region = await pool.query('SELECT 1 FROM regions WHERE code = $1', [deliveryAddress.region]);
    if (!region.rowCount) {
      throw new HttpError(400, 'invalid_region', 'Unknown delivery region', { region: deliveryAddress.region });
    }
    const normalizedPromo = normalizePromoCode(promoCode);
    // Неизвестный промокод — ошибка до каких-либо изменений, а не молчаливое игнорирование.
    if (normalizedPromo !== null && !(normalizedPromo in PROMO_CODES)) {
      throw new HttpError(400, 'invalid_promo_code', 'Unknown promo code', { promoCode: normalizedPromo });
    }
    const orderId = await withTransaction(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);

      const cart = await client.query<{
        productId: number;
        name: string;
        priceKopecks: number;
        currency: Currency;
        stock: number;
        isActive: boolean;
        quantity: number;
      }>(
        `SELECT p.id AS "productId", p.name, p.price_kopecks AS "priceKopecks", p.currency, p.stock,
                p.is_active AS "isActive", c.quantity
         FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1
         ORDER BY p.id
         FOR UPDATE OF p`,
        [userId],
      );
      if (cart.rows.length === 0) throw badRequest('Cart is empty');

      // В одном заказе нельзя смешивать валюты. Корзина это уже не допускает, но валюту
      // товара мог поменять администратор, поэтому проверяем под блокировкой товаров.
      const currencies = [...new Set(cart.rows.map((i) => i.currency))];
      if (currencies.length > 1) {
        throw new HttpError(409, 'mixed_currencies', 'All products in an order must have the same currency', {
          currencies,
          items: cart.rows.map((i) => ({ productId: i.productId, currency: i.currency })),
        });
      }
      const currency = currencies[0];

      const problems = cart.rows
        .filter((i) => !i.isActive || i.stock < i.quantity)
        .map((i) => ({
          productId: i.productId,
          requested: i.quantity,
          available: i.isActive ? i.stock : 0,
        }));
      if (problems.length > 0) throw conflict('Insufficient stock for some products', problems);

      const productIds = cart.rows.map((i) => i.productId);
      const quantities = cart.rows.map((i) => i.quantity);
      await client.query(
        `UPDATE products p SET stock = p.stock - x.qty, updated_at = now()
         FROM unnest($1::bigint[], $2::int[]) AS x(id, qty)
         WHERE p.id = x.id`,
        [productIds, quantities],
      );

      const subtotal = cart.rows.reduce((sum, i) => sum + i.priceKopecks * i.quantity, 0);
      // Запас на умножение при расчёте процента скидки.
      if (!Number.isSafeInteger(subtotal * 100)) throw badRequest('Order total is too large');
      const pricing = calculateOrderPricing(subtotal, currency, normalizedPromo);

      const order = await client.query<{ id: number }>(
        `INSERT INTO orders (user_id, status, subtotal_kopecks, discount_kopecks, total_kopecks, currency,
                             discount_type, discount_percent, promo_code, delivery_address, delivery_region)
         VALUES ($1, 'pending_payment', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          userId,
          pricing.subtotalKopecks,
          pricing.discountKopecks,
          pricing.totalKopecks,
          currency,
          pricing.discount?.type ?? null,
          pricing.discount?.percent ?? null,
          // Промокод сохраняем, даже если победила скидка за объём: это факт ввода покупателем.
          normalizedPromo,
          JSON.stringify(deliveryAddress),
          deliveryAddress.region,
        ],
      );
      const newOrderId = order.rows[0].id;

      await client.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
         SELECT $1, x.product_id, x.name, x.price, x.qty
         FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::int[]) AS x(product_id, name, price, qty)`,
        [
          newOrderId,
          productIds,
          cart.rows.map((i) => i.name),
          cart.rows.map((i) => i.priceKopecks),
          quantities,
        ],
      );

      await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
      return newOrderId;
    });

    const created = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [orderId]);
    const [order] = await attachItems(pool, created.rows);
    res.status(201).json(order);
  }),
);

// Покупатель видит только свои заказы; менеджер и администратор (orders:read:region) — заказы
// своего региона доставки, с фильтрами. Сотрудник без региона получает пустой список.
// Поддержка своих заказов не имеет и получит пустой список; платежи она смотрит через /api/payments.
router.get(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const q = listQuery.parse(req.query);
    const where: string[] = [];
    const values: unknown[] = [];
    if (can(req.user, 'orders:read:region')) {
      values.push(req.user.region);
      // NULL-регион сотрудника не совпадёт ни с одним заказом.
      where.push(`delivery_region = $${values.length}`);
      if (q.userId !== undefined) {
        values.push(q.userId);
        where.push(`user_id = $${values.length}`);
      }
    } else {
      values.push(req.user.id);
      where.push(`user_id = $${values.length}`);
    }
    if (q.status) {
      values.push(q.status);
      where.push(`status = $${values.length}`);
    }
    values.push(q.limit, q.offset);
    const sql = `${SELECT_ORDER} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC, id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`;
    const result = await pool.query<OrderRow>(sql, values);
    res.json({ items: await attachItems(pool, result.rows) });
  }),
);

router.get(
  '/:id',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const result = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [id]);
    const order = result.rows[0];
    if (!order || !canReadOrder(req.user, order)) throw notFound('Order not found');
    const [withItems] = await attachItems(pool, [order]);
    const payments = await pool.query(
      `SELECT id, method, amount_kopecks AS "amountKopecks", currency, status, card_last4 AS "cardLast4",
              provider_order_id AS "paypalOrderId", payer_email AS "payerEmail",
              approval_url AS "approvalUrl",
              gateway_transaction_id AS "transactionId", decline_reason AS "declineReason",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM payments WHERE order_id = $1 ORDER BY id`,
      [id],
    );
    const refunds = await pool.query(
      `SELECT id, payment_id AS "paymentId", method, amount_kopecks AS "amountKopecks", currency, status, reason,
              provider_refund_id AS "refundId", failure_reason AS "failureReason", created_at AS "createdAt"
       FROM refunds WHERE order_id = $1 ORDER BY id`,
      [id],
    );
    res.json({ ...withItems, payments: payments.rows, refunds: refunds.rows });
  }),
);

async function loadOrderWithItems(id: number) {
  const result = await pool.query<OrderRow>(`${SELECT_ORDER} WHERE id = $1`, [id]);
  const [order] = await attachItems(pool, result.rows);
  return order;
}

/** Блокирует заказ покупателя и проверяет, что его ещё можно оплатить. */
async function lockPayableOrder(client: PoolClient, id: number, user: AuthUser): Promise<OrderRow> {
  // Платит только владелец заказа.
  const order = await lockOrderForUser(client, id, user, 'orders:cancel:region');
  if (order.userId !== user.id) throw forbidden();
  if (order.status === 'cancelled' || order.status === 'cancelling') throw conflict('Order is cancelled');
  if (order.status !== 'pending_payment') throw conflict('Order is already paid');
  // Бизнес-правило: заказ на сумму меньше минимальной оплатить нельзя (любым способом).
  // Сравнивается сумма после скидки (totalKopecks).
  // Проверка здесь покрывает оплату картой, создание PayPal-оплаты и её capture.
  const minimum = MIN_PAYABLE_AMOUNT[order.currency];
  if (order.totalKopecks < minimum) {
    throw new HttpError(
      422,
      'amount_below_minimum',
      `Order total is below the minimum payable amount of ${formatMoney(minimum, order.currency)}`,
      { totalKopecks: order.totalKopecks, minimumKopecks: minimum, currency: order.currency },
    );
  }
  return order;
}

/**
 * Сумма нового платежа: запрошенная или весь остаток. Остаток = total − успешные − ожидающие
 * (начатые PayPal-оплаты резервируют свою сумму), поэтому переплата невозможна.
 */
function resolvePaymentAmount(order: OrderRow, requested: number | undefined): number {
  const remaining = order.remainingKopecks;
  if (remaining <= 0) {
    throw new HttpError(409, 'nothing_to_pay', 'The whole order amount is already paid or reserved by pending payments', {
      totalKopecks: order.totalKopecks,
      paidKopecks: order.paidKopecks,
      pendingKopecks: order.pendingKopecks,
    });
  }
  const amount = requested ?? remaining;
  if (amount > remaining) {
    throw new HttpError(422, 'overpayment', 'Payment amount exceeds the remaining order amount', {
      amountKopecks: amount,
      remainingKopecks: remaining,
    });
  }
  return amount;
}

/** Если успешные платежи покрывают сумму заказа — переводит заказ в paid. Вызывать под блокировкой заказа. */
async function settleIfFullyPaid(client: PoolClient, order: OrderRow): Promise<boolean> {
  const sum = await client.query<{ paid: number }>(
    `SELECT COALESCE(SUM(amount_kopecks), 0)::bigint AS paid FROM payments
     WHERE order_id = $1 AND status = 'succeeded'`,
    [order.id],
  );
  if (sum.rows[0].paid >= order.totalKopecks) {
    await markOrderPaid(client, order.id);
    return true;
  }
  return false;
}

/**
 * Оплата заказа, в том числе частями: тело может содержать amountKopecks (по умолчанию —
 * весь остаток). Платежи можно делать разными способами. Заказ становится paid, когда сумма
 * успешных платежей достигает суммы заказа (после скидки). Переплата запрещена (422 overpayment).
 * Способ выбирает покупатель:
 *  - card: синхронное списание через карточный шлюз, ответ 200 (или 402 при отказе);
 *  - paypal: создаётся заказ в PayPal, ответ 202 с approvalUrl; сумма резервируется до capture
 *    или аннулирования. Покупатель подтверждает оплату в PayPal, после чего клиент вызывает
 *    POST /:id/pay/paypal/capture.
 * Заказ блокируется на время обращения к провайдеру, поэтому параллельные оплата/отмена
 * одного заказа сериализуются. Для реальных провайдеров с сетевыми задержками стоит
 * перейти на промежуточный статус и вызов вне транзакции.
 */
router.post(
  '/:id/pay',
  requirePermission('shop:buy'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const body = paySchema.parse(req.body);
    const headerKey = req.header('Idempotency-Key');
    const idempotencyKey = `order-${id}-${headerKey && headerKey.length <= 100 ? headerKey : randomUUID()}`;

    if (body.method === 'paypal') {
      const payment = await withTransaction(async (client) => {
        const order = await lockPayableOrder(client, id, req.user);

        // Повтор запроса «оплатить остаток», когда остаток уже зарезервирован начатой
        // PayPal-оплатой, возвращает её же, а не ошибку.
        if (body.amountKopecks === undefined && order.remainingKopecks <= 0 && order.pendingKopecks > 0) {
          const existing = await client.query<{ paypalOrderId: string; approvalUrl: string; amountKopecks: number }>(
            `SELECT provider_order_id AS "paypalOrderId", approval_url AS "approvalUrl",
                    amount_kopecks AS "amountKopecks"
             FROM payments WHERE order_id = $1 AND method = 'paypal' AND status = 'pending'
             ORDER BY id DESC LIMIT 1`,
            [order.id],
          );
          if (existing.rows[0]) return existing.rows[0];
        }
        const amount = resolvePaymentAmount(order, body.amountKopecks);

        const ppOrder = await paypalClient.createOrder(
          {
            intent: 'CAPTURE',
            purchase_units: [
              {
                reference_id: String(order.id),
                description: `Order #${order.id}`,
                amount: {
                  currency_code: order.currency,
                  value: minorToDecimalString(amount, order.currency),
                },
              },
            ],
            application_context: { return_url: body.returnUrl, cancel_url: body.cancelUrl },
          },
          idempotencyKey,
        );
        const approvalUrl = ppOrder.links.find((l) => l.rel === 'approve')?.href;
        if (!approvalUrl) throw new HttpError(502, 'payment_provider_error', 'PayPal returned no approval link');

        // Повтор с тем же Idempotency-Key: PayPal вернул уже созданный заказ — не дублируем платёж.
        const known = await client.query<{ amountKopecks: number }>(
          `SELECT amount_kopecks AS "amountKopecks" FROM payments WHERE method = 'paypal' AND provider_order_id = $1`,
          [ppOrder.id],
        );
        if (known.rows[0]) {
          return { paypalOrderId: ppOrder.id, approvalUrl, amountKopecks: known.rows[0].amountKopecks };
        }

        await client.query(
          `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, provider_order_id, approval_url)
           VALUES ($1, 'paypal', $2, $3, 'pending', $4, $5)`,
          [order.id, amount, order.currency, ppOrder.id, approvalUrl],
        );
        return { paypalOrderId: ppOrder.id, approvalUrl, amountKopecks: amount };
      });

      res.status(202).json({
        method: 'paypal',
        status: 'pending_approval',
        paypalOrderId: payment.paypalOrderId,
        approvalUrl: payment.approvalUrl,
        amountKopecks: payment.amountKopecks,
        order: await loadOrderWithItems(id),
      });
      return;
    }

    const { card } = body;
    const outcome = await withTransaction(async (client) => {
      const order = await lockPayableOrder(client, id, req.user);
      const amount = resolvePaymentAmount(order, body.amountKopecks);

      const charge = await paymentGateway.charge({
        amountKopecks: amount,
        currency: order.currency,
        card,
        description: `Order #${order.id}`,
        idempotencyKey,
      });

      const last4 = card.number.slice(-4);
      if (charge.status === 'succeeded') {
        await client.query(
          `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, card_last4, gateway_transaction_id)
           VALUES ($1, 'card', $2, $3, 'succeeded', $4, $5)`,
          [order.id, amount, order.currency, last4, charge.transactionId],
        );
        const fullyPaid = await settleIfFullyPaid(client, order);
        return { ...charge, amount, fullyPaid };
      }
      await client.query(
        `INSERT INTO payments (order_id, method, amount_kopecks, currency, status, card_last4, decline_reason)
         VALUES ($1, 'card', $2, $3, 'declined', $4, $5)`,
        [order.id, amount, order.currency, last4, charge.reason],
      );
      return charge;
    });

    if (outcome.status === 'declined') {
      throw new HttpError(402, 'payment_declined', 'Payment was declined', { reason: outcome.reason });
    }
    res.json({
      method: 'card',
      amountKopecks: outcome.amount,
      fullyPaid: outcome.fullyPaid,
      order: await loadOrderWithItems(id),
      transactionId: outcome.transactionId,
    });
  }),
);

async function markOrderPaid(client: PoolClient, orderId: number) {
  await client.query(`UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, [orderId]);
  // Прочие незавершённые попытки (например, начатая PayPal-оплата) больше не нужны.
  const pending = await client.query<{ id: number; providerOrderId: string | null }>(
    `UPDATE payments SET status = 'voided', updated_at = now()
     WHERE order_id = $1 AND status = 'pending'
     RETURNING id, provider_order_id AS "providerOrderId"`,
    [orderId],
  );
  await voidPayPalOrders(pending.rows.map((r) => r.providerOrderId));
}

async function voidPayPalOrders(ids: Array<string | null>) {
  for (const ppId of ids) {
    if (!ppId) continue;
    // Аннулирование в PayPal — best effort: неподтверждённый заказ PayPal истекает сам.
    await paypalClient.voidOrder(ppId).catch((err) => console.error('PayPal void failed', ppId, err));
  }
}

/**
 * Завершение PayPal-оплаты после подтверждения покупателем: capture в PayPal.
 * Идемпотентно на стороне PayPal; повтор после успешной оплаты вернёт 409.
 */
router.post(
  '/:id/pay/paypal/capture',
  requirePermission('shop:buy'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const { paypalOrderId } = z.object({ paypalOrderId: z.string().min(1).max(100).optional() }).parse(req.body ?? {});

    const outcome = await withTransaction(async (client) => {
      const order = await lockPayableOrder(client, id, req.user);
      const payments = await client.query<{
        id: number;
        providerOrderId: string;
        amountKopecks: number;
        currency: Currency;
      }>(
        `SELECT id, provider_order_id AS "providerOrderId", amount_kopecks AS "amountKopecks", currency
         FROM payments
         WHERE order_id = $1 AND method = 'paypal' AND status = 'pending'
           AND ($2::text IS NULL OR provider_order_id = $2)
         ORDER BY id DESC LIMIT 1`,
        [order.id, paypalOrderId ?? null],
      );
      const payment = payments.rows[0];
      if (!payment) throw notFound('No pending PayPal payment for this order');

      let capture;
      try {
        capture = await paypalClient.captureOrder(payment.providerOrderId, `capture-${payment.id}`);
      } catch (err) {
        if (err instanceof PayPalApiError && err.code === 'ORDER_NOT_APPROVED') {
          throw new HttpError(409, 'payment_not_approved', 'Payer has not approved the payment in PayPal yet');
        }
        if (err instanceof PayPalApiError) {
          throw new HttpError(502, 'payment_provider_error', err.message);
        }
        throw err;
      }

      const captured = capture.purchase_units[0]?.payments.captures[0];
      const payerEmail = capture.payer?.email_address ?? null;
      const ok =
        capture.status === 'COMPLETED' &&
        captured?.status === 'COMPLETED' &&
        captured.amount.currency_code === order.currency &&
        payment.currency === order.currency &&
        // Списано ровно столько, сколько зарезервировано этим платежом.
        decimalStringToMinor(captured.amount.value, order.currency) === payment.amountKopecks;

      if (ok) {
        await client.query(
          `UPDATE payments SET status = 'succeeded', gateway_transaction_id = $2, payer_email = $3, updated_at = now()
           WHERE id = $1`,
          [payment.id, captured.id, payerEmail],
        );
        const fullyPaid = await settleIfFullyPaid(client, order);
        return {
          status: 'succeeded' as const,
          transactionId: captured.id,
          amount: payment.amountKopecks,
          fullyPaid,
        };
      }

      const reason = capture.status === 'COMPLETED' ? 'amount_mismatch' : 'paypal_declined';
      await client.query(
        `UPDATE payments SET status = 'declined', decline_reason = $2, payer_email = $3, updated_at = now()
         WHERE id = $1`,
        [payment.id, reason, payerEmail],
      );
      return { status: 'declined' as const, reason };
    });

    if (outcome.status === 'declined') {
      throw new HttpError(402, 'payment_declined', 'Payment was declined', { reason: outcome.reason });
    }
    res.json({
      method: 'paypal',
      amountKopecks: outcome.amount,
      fullyPaid: outcome.fullyPaid,
      order: await loadOrderWithItems(id),
      transactionId: outcome.transactionId,
    });
  }),
);

interface SucceededPayment {
  id: number;
  method: 'card' | 'paypal';
  amountKopecks: number;
  currency: Currency;
  transactionId: string;
}

type RefundOutcome =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

/** Возврат через того же провайдера, которым был оплачен заказ. */
async function refundPayment(payment: SucceededPayment, reason: string): Promise<RefundOutcome> {
  const requestId = `refund-payment-${payment.id}`;
  if (payment.method === 'card') {
    const result = await paymentGateway.refund({
      transactionId: payment.transactionId,
      amountKopecks: payment.amountKopecks,
      currency: payment.currency,
      reason,
      idempotencyKey: requestId,
    });
    return result.status === 'succeeded' ? result : { status: 'failed', reason: result.reason };
  }
  try {
    const result = await paypalClient.refundCapture(
      payment.transactionId,
      {
        amount: {
          currency_code: payment.currency,
          value: minorToDecimalString(payment.amountKopecks, payment.currency),
        },
        note_to_payer: reason.slice(0, 255),
      },
      requestId,
    );
    // PENDING в реальном PayPal означает, что возврат будет завершён позже; заглушка
    // всегда отвечает COMPLETED, поэтому здесь PENDING считаем неуспехом.
    return result.status === 'COMPLETED'
      ? { status: 'succeeded', refundId: result.id }
      : { status: 'failed', reason: `paypal_refund_${result.status.toLowerCase()}` };
  } catch (err) {
    if (err instanceof PayPalApiError) return { status: 'failed', reason: err.code.toLowerCase() };
    throw err;
  }
}

const cancelSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

/**
 * Отмена заказа. Доступна владельцу и администратору; тело: {reason} — причина отмены (обязательна).
 * Отменить можно только пока сборка не начата (assembly_started_at IS NULL), независимо от оплаты.
 *  - Возвращаются все успешные платежи (заказ может быть оплачен частями, разными способами),
 *    каждый — через своего провайдера, в валюте заказа, с причиной. Ожидающие PayPal-оплаты аннулируются.
 *  - Если провайдер отказал в возврате какого-то платежа: уже сделанные возвраты сохраняются
 *    (их нельзя откатить), неудачная попытка записывается, ответ 502. Если хоть что-то уже возвращено,
 *    заказ переходит в cancelling — из него возможна только повторная отмена, которая вернёт
 *    оставшиеся платежи (уже возвращённые пропускаются; ключ идемпотентности возврата — по платежу).
 *    Если ничего не возвращено, заказ остаётся в прежнем статусе.
 *  - После всех возвратов: остатки возвращаются на склад, заказ — cancelled.
 *  - сборка начата / delivered / cancelled: отмена невозможна (409).
 * Покупателю ставится уведомление с причиной в outbox в той же транзакции.
 * Начало сборки и отмена блокируют одну и ту же строку заказа, поэтому гонки между ними нет.
 */
router.post(
  '/:id/cancel',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    const { reason } = cancelSchema.parse(req.body ?? {});
    const outcome = await withTransaction(async (client) => {
      // Свой заказ отменяет владелец; чужой — сотрудник с orders:cancel:region (менеджер, администратор)
      // и только в своём регионе доставки.
      const order = await lockOrderForUser(client, id, req.user, 'orders:cancel:region');
      if (order.status === 'delivered') throw conflict('Delivered order cannot be cancelled');
      if (order.status === 'cancelled') throw conflict('Order is already cancelled');
      if (order.assemblyStartedAt) {
        throw new HttpError(409, 'assembly_started', 'Order cannot be cancelled after assembly has started', {
          assemblyStartedAt: order.assemblyStartedAt,
        });
      }
      // Все успешные платежи заказа и уже сделанные по ним возвраты (после прошлой неудачной попытки).
      const paid = await client.query<SucceededPayment & { refundId: string | null }>(
        `SELECT p.id, p.method, p.amount_kopecks AS "amountKopecks", p.currency,
                p.gateway_transaction_id AS "transactionId", r.provider_refund_id AS "refundId"
         FROM payments p
         LEFT JOIN refunds r ON r.payment_id = p.id AND r.status = 'succeeded'
         WHERE p.order_id = $1 AND p.status = 'succeeded'
         ORDER BY p.id`,
        [id],
      );
      const toRefund = paid.rows.filter((p) => p.refundId === null);
      // Отмена заказа с деньгами означает возврат.
      if (toRefund.length > 0 && !can(req.user, 'refunds:create')) throw forbidden('Refunds are not allowed');
      for (const p of paid.rows) {
        if (!p.transactionId || p.currency !== order.currency) {
          throw new HttpError(500, 'payment_inconsistent', `Payment ${p.id} cannot be refunded in order currency`);
        }
      }

      const refunds: Array<{
        paymentId: number;
        method: 'card' | 'paypal';
        amountKopecks: number;
        currency: Currency;
        refundId: string;
      }> = paid.rows
        .filter((p) => p.refundId !== null)
        .map((p) => ({
          paymentId: p.id,
          method: p.method,
          amountKopecks: p.amountKopecks,
          currency: p.currency,
          refundId: p.refundId as string,
        }));
      const failures: Array<{ paymentId: number; method: string; amountKopecks: number; reason: string }> = [];

      // Возврат каждого платежа — в валюте заказа, на полную сумму платежа, через того же провайдера.
      for (const payment of toRefund) {
        const result = await refundPayment(payment, reason);
        if (result.status === 'failed') {
          await client.query(
            `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, failure_reason, reason)
             VALUES ($1, $2, $3, $4, $5, 'failed', $6, $7)`,
            [id, payment.id, payment.method, payment.amountKopecks, payment.currency, result.reason, reason],
          );
          failures.push({
            paymentId: payment.id,
            method: payment.method,
            amountKopecks: payment.amountKopecks,
            reason: result.reason,
          });
          continue;
        }
        await client.query(
          `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, provider_refund_id, reason)
           VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7)`,
          [id, payment.id, payment.method, payment.amountKopecks, payment.currency, result.refundId, reason],
        );
        refunds.push({
          paymentId: payment.id,
          method: payment.method,
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
          refundId: result.refundId,
        });
      }

      if (failures.length > 0) {
        let voidedPayPal: Array<string | null> = [];
        if (refunds.length > 0) {
          // Часть денег уже возвращена: блокируем дальнейшие оплаты и сборку до завершения отмены.
          await client.query(
            `UPDATE orders SET status = 'cancelling', cancellation_reason = $2, cancelled_by = $3 WHERE id = $1`,
            [id, reason, req.user.id],
          );
          const voided = await client.query<{ providerOrderId: string | null }>(
            `UPDATE payments SET status = 'voided', updated_at = now()
             WHERE order_id = $1 AND status = 'pending'
             RETURNING provider_order_id AS "providerOrderId"`,
            [id],
          );
          voidedPayPal = voided.rows.map((r) => r.providerOrderId);
        }
        return { status: 'refund_failed' as const, failures, refunds, voidedPayPal };
      }

      // Блокируем товары в порядке id, как и при оформлении, чтобы избежать дедлоков.
      await client.query(
        `SELECT p.id FROM products p JOIN order_items oi ON oi.product_id = p.id
         WHERE oi.order_id = $1 ORDER BY p.id FOR UPDATE OF p`,
        [id],
      );
      await client.query(
        `UPDATE products p SET stock = p.stock + oi.quantity, updated_at = now()
         FROM order_items oi WHERE oi.order_id = $1 AND oi.product_id = p.id`,
        [id],
      );
      await client.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $2, cancelled_by = $3
         WHERE id = $1`,
        [id, reason, req.user.id],
      );
      // Начатые, но не завершённые PayPal-оплаты аннулируем, чтобы capture стал невозможен.
      const voided = await client.query<{ providerOrderId: string | null }>(
        `UPDATE payments SET status = 'voided', updated_at = now()
         WHERE order_id = $1 AND status = 'pending'
         RETURNING provider_order_id AS "providerOrderId"`,
        [id],
      );
      const byWhom = order.userId === req.user.id ? 'по вашему запросу' : 'сотрудником магазина';
      const methodName = (m: string) => (m === 'card' ? 'банковская карта' : 'PayPal');
      const refundedTotal = refunds.reduce((sum, r) => sum + r.amountKopecks, 0);
      const refundText =
        refunds.length > 0
          ? `Деньги в размере ${formatMoney(refundedTotal, order.currency)} возвращены теми же способами оплаты: ${refunds
              .map((r) => `${formatMoney(r.amountKopecks, r.currency)} (${methodName(r.method)})`)
              .join(', ')}.`
          : 'Оплат по заказу не было, списаний не было.';
      await enqueueNotification(
        client,
        order.userId,
        `Заказ №${id} отменён`,
        `Ваш заказ №${id} отменён ${byWhom}. Причина: ${reason}. ${refundText}`,
      );

      return {
        status: 'cancelled' as const,
        voidedPayPal: voided.rows.map((r) => r.providerOrderId),
        refunds,
      };
    });

    await voidPayPalOrders(outcome.voidedPayPal);
    if (outcome.status === 'refund_failed') {
      throw new HttpError(
        502,
        'refund_failed',
        outcome.refunds.length > 0
          ? 'Some refunds failed; order is in status cancelling, retry cancellation to refund the rest'
          : 'Payment provider rejected the refund; order was not cancelled',
        { failures: outcome.failures, refunded: outcome.refunds },
      );
    }
    dispatchSoon();
    res.json({ order: await loadOrderWithItems(id), refunds: outcome.refunds });
  }),
);

/**
 * Начало сборки (orders:assemble — менеджер, администратор). Допустимо для неоплаченного
 * и оплаченного заказа; после этого заказ отменить нельзя. Повторный вызов — 409.
 */
router.post(
  '/:id/start-assembly',
  requirePermission('orders:assemble'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    await withTransaction(async (client) => {
      const order = await lockOrderForUser(client, id, req.user, 'orders:assemble');
      if (order.assemblyStartedAt) throw conflict('Assembly has already started');
      if (order.status !== 'pending_payment' && order.status !== 'paid') {
        throw conflict(`Assembly cannot start for an order in status ${order.status}`);
      }
      await client.query(
        `UPDATE orders SET assembly_started_at = now(), assembly_started_by = $2 WHERE id = $1`,
        [id, req.user.id],
      );
    });
    res.json(await loadOrderWithItems(id));
  }),
);

/** Отметка о доставке (orders:deliver — администратор). Только для оплаченного заказа; после неё отмена невозможна. */
router.post(
  '/:id/deliver',
  requirePermission('orders:deliver'),
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = orderIdParam.parse(req.params.id);
    await withTransaction(async (client) => {
      const order = await lockOrderForUser(client, id, req.user, 'orders:deliver');
      if (order.status === 'delivered') throw conflict('Order is already delivered');
      if (order.status !== 'paid') throw conflict('Only paid orders can be marked as delivered');
      await client.query(`UPDATE orders SET status = 'delivered', delivered_at = now() WHERE id = $1`, [id]);
      await enqueueNotification(client, order.userId, `Заказ №${id} доставлен`, `Ваш заказ №${id} доставлен.`);
    });
    dispatchSoon();
    res.json(await loadOrderWithItems(id));
  }),
);

export default router;
