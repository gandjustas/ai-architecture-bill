import { randomUUID } from 'crypto';
import { Currency, formatAmount, MIN_PAYMENT_MINOR_RUB, toRubMinor } from '../../lib/currency';
import { HttpError } from '../../lib/errors';
import { Region } from '../../lib/regions';

export type PaymentMethod = 'card' | 'paypal';

export type PaymentStatus =
  | 'pending'    // ожидает подтверждения (PayPal, между create и approval)
  | 'approved'   // подтверждён покупателем на стороне PayPal, до capture
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface CardInput {
  number: string;
  holder: string;
  /** Срок действия в формате MM/YY. */
  expiry: string;
  cvc: string;
}

export interface GatewayResult {
  status: 'succeeded' | 'failed';
  transactionId: string;
  message: string;
}

export interface PaymentRecord {
  id: number;
  order_id: number;
  method: PaymentMethod;
  currency: Currency;
  amount_minor: string; // BIGINT pg возвращает строкой
  status: PaymentStatus;
  card_last4: string | null;
  transaction_id: string | null;
  payer_email: string | null;
  approval_token: string | null;
  message: string;
  created_at: Date;
  updated_at: Date;
}

export interface PaymentDto {
  id: number;
  orderId: number;
  method: PaymentMethod;
  currency: Currency;
  amountMinor: number;
  status: PaymentStatus;
  cardLast4: string | null;
  transactionId: string | null;
  payerEmail: string | null;
  message: string;
  createdAt: Date;
  updatedAt: Date;
}

export function toPaymentDto(row: PaymentRecord): PaymentDto {
  return {
    id: row.id,
    orderId: row.order_id,
    method: row.method,
    currency: row.currency,
    amountMinor: Number(row.amount_minor),
    status: row.status,
    cardLast4: row.card_last4,
    transactionId: row.transaction_id,
    payerEmail: row.payer_email,
    message: row.message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const PAYMENT_METHODS: PaymentMethod[] = ['card', 'paypal'];

export const PAYMENT_STATUSES: PaymentStatus[] = [
  'pending',
  'approved',
  'succeeded',
  'failed',
  'cancelled',
];

/** Список платежей с фильтрами (для сотрудников: только своего региона). */
export async function listPayments(opts: {
  /** Регион сотрудника — платежи видны только по заказам этого региона. */
  region: Region;
  orderId?: number;
  method?: PaymentMethod;
  status?: PaymentStatus;
  limit: number;
  offset: number;
}): Promise<{ items: PaymentDto[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  // Регион берём из заказа доставки.
  params.push(opts.region);
  conditions.push(`o.delivery_region = $${params.length}`);
  if (opts.orderId !== undefined) {
    params.push(opts.orderId);
    conditions.push(`p.order_id = $${params.length}`);
  }
  if (opts.method) {
    params.push(opts.method);
    conditions.push(`p.method = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    conditions.push(`p.status = $${params.length}`);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  params.push(opts.limit, opts.offset);

  const { rows } = await pool.query<PaymentRecord>(
    `SELECT p.* FROM payments p
     JOIN orders o ON o.id = p.order_id
     ${where} ORDER BY p.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const { rows: countRows } = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     ${where}`,
    params.slice(0, params.length - 2),
  );
  return { items: rows.map(toPaymentDto), total: Number(countRows[0].total) };
}

/**
 * Бизнес-правило: заказ нельзя оплатить, если его сумма меньше 100 ₽
 * в эквиваленте (2 USD, 2 EUR по фиксированным тестовым курсам).
 * Проверяется на всех входах в оплату: карта, PayPal create/capture.
 */
export function assertMinimumPaymentAmount(amountMinor: number, currency: Currency): void {
  if (toRubMinor(amountMinor, currency) < MIN_PAYMENT_MINOR_RUB) {
    throw new HttpError(
      422,
      `Сумма заказа ${formatAmount(amountMinor, currency)} ниже минимальной для оплаты ` +
        `(минимум — ${formatAmount(MIN_PAYMENT_MINOR_RUB, 'RUB')}, т.е. 2.00 USD или 2.00 EUR)`,
      {
        amountMinor,
        currency,
        minimumRubMinor: MIN_PAYMENT_MINOR_RUB,
      },
    );
  }
}

function fail(message: string): GatewayResult {
  return { status: 'failed', transactionId: randomUUID(), message };
}

/**
 * Заглушка карточного шлюза. Синхронно «проводит» платёж по правилам:
 *  - карта с номером, оканчивающимся на "0000", — отказ "недостаточно средств";
 *  - просроченная карта или некорректные реквизиты — отказ;
 *  - любая другая карта — успех.
 * Реальные карты не сохраняются: наружу отдаём только последние 4 цифры.
 */
export function charge(amountMinor: number, card: CardInput): GatewayResult {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    return fail('Некорректная сумма платежа');
  }

  const digits = card.number.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return fail('Некорректный номер карты');
  }

  const expiryMatch = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(card.expiry);
  if (!expiryMatch) {
    return fail('Некорректный срок действия карты (ожидается формат MM/YY)');
  }
  const month = Number(expiryMatch[1]);
  const year = 2000 + Number(expiryMatch[2]);
  // Карта действительна до конца указанного месяца.
  const expiresAt = new Date(year, month, 1);
  if (expiresAt.getTime() <= Date.now()) {
    return fail('Карта просрочена');
  }

  if (!/^\d{3,4}$/.test(card.cvc)) {
    return fail('Некорректный CVC-код');
  }
  if (card.holder.trim().length < 2) {
    return fail('Некорректное имя держателя карты');
  }

  if (digits.endsWith('0000')) {
    return fail('Недостаточно средств на карте');
  }

  return {
    status: 'succeeded',
    transactionId: randomUUID(),
    message: 'Платёж успешно проведён (тестовый шлюз)',
  };
}

/**
 * Заглушка возврата средств карточным шлюзом (refund по транзакции оплаты).
 * Возвращается та же сумма, что была списана при оплате.
 */
export function refundCard(
  transactionId: string,
  amountMinor: number,
): { status: 'succeeded' | 'failed'; transactionId: string; message: string } {
  if (!transactionId) {
    return { status: 'failed', transactionId: '', message: 'Не указана транзакция оплаты' };
  }
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    return { status: 'failed', transactionId, message: 'Некорректная сумма возврата' };
  }
  return {
    status: 'succeeded',
    transactionId: randomUUID(),
    message: 'Возврат успешно проведён (тестовый шлюз)',
  };
}
