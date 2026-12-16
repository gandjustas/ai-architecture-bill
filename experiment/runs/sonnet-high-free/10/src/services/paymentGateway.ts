import { randomUUID } from 'node:crypto';
import type { Currency } from '../currency';

/**
 * ЗАГЛУШКА платёжного шлюза. Реальных списаний не происходит.
 *
 * Правила имитации:
 *  - номер карты не проходит проверку Луна      -> отказ `invalid_card_number`
 *  - срок действия карты истёк                  -> отказ `expired_card`
 *  - номер карты оканчивается на 0002           -> отказ `insufficient_funds`
 *  - номер карты оканчивается на 0003           -> отказ `card_blocked`
 *  - любая другая валидная карта                -> успешное списание
 *
 * Тестовые карты: 4242424242424242 (успех), 4000000000000002 (недостаточно средств).
 */

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvv: string;
  holder?: string;
}

export interface ChargeRequest {
  orderId: number;
  amountKopecks: number; // минорные единицы валюты заказа
  currency: Currency;
  card: CardDetails;
}

/**
 * Успешные списания: возврат должен идти в той же валюте, а сумма всех возвратов по списанию
 * (их может быть несколько — частичные возвраты) не должна превышать сумму списания.
 */
const charges = new Map<string, { currency: Currency; amountKopecks: number; refundedKopecks: number }>();

export type ChargeResult =
  | { success: true; reference: string }
  | { success: false; reason: string; message: string };

function luhnValid(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let digit = number.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function isExpired(expMonth: number, expYear: number, now = new Date()): boolean {
  // Карта действует до конца указанного месяца включительно.
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return expYear < year || (expYear === year && expMonth < month);
}

/**
 * Возврат на карту. Правила имитации:
 *  - платёж по карте, оканчивающейся на 1111 (4111111111111111), банк отклоняет возврат (`refund_declined`);
 *  - возврат в другой валюте — `currency_mismatch`; сумма возвратов по списанию больше суммы
 *    списания — `refund_amount_exceeds_charge` (по одному списанию возможно несколько частичных возвратов);
 *  - всё остальное — успех.
 * requestId — ключ идемпотентности: повтор с тем же ключом возвращает тот же результат
 * и не создаёт второй возврат.
 */
export interface RefundCardRequest {
  requestId: string;
  chargeReference: string;
  amountKopecks: number;
  currency: Currency;
  cardLast4: string;
  /** Причина возврата (причина отмены заказа или возврата позиций), передаётся шлюзу. */
  reason: string;
}

const refundResults = new Map<string, ChargeResult>();

export async function refundCard(req: RefundCardRequest): Promise<ChargeResult> {
  const known = refundResults.get(req.requestId);
  if (known) return known;

  // Возврат только в валюте списания и в пределах его суммы (если шлюз помнит списание;
  // состояние заглушки живёт в памяти процесса).
  const charge = charges.get(req.chargeReference);
  if (charge && charge.currency !== req.currency) {
    return { success: false, reason: 'currency_mismatch', message: 'Возврат должен быть в валюте списания' };
  }
  if (charge && charge.refundedKopecks + req.amountKopecks > charge.amountKopecks) {
    return {
      success: false,
      reason: 'refund_amount_exceeds_charge',
      message: 'Сумма возвратов превышает сумму списания',
    };
  }

  const result: ChargeResult =
    req.cardLast4 === '1111'
      ? { success: false, reason: 'refund_declined', message: 'Банк-эмитент отклонил возврат' }
      : { success: true, reference: `stub_refund_${randomUUID()}` };
  // Отказ не запоминаем: повторная попытка (новая с тем же ключом) должна снова дойти до шлюза.
  if (result.success) {
    if (charge) charge.refundedKopecks += req.amountKopecks;
    refundResults.set(req.requestId, result);
  }
  return result;
}

export async function chargeCard(req: ChargeRequest): Promise<ChargeResult> {
  const { card } = req;

  if (!luhnValid(card.number)) {
    return { success: false, reason: 'invalid_card_number', message: 'Некорректный номер карты' };
  }
  if (isExpired(card.expMonth, card.expYear)) {
    return { success: false, reason: 'expired_card', message: 'Срок действия карты истёк' };
  }
  if (card.number.endsWith('0002')) {
    return { success: false, reason: 'insufficient_funds', message: 'Недостаточно средств на карте' };
  }
  if (card.number.endsWith('0003')) {
    return { success: false, reason: 'card_blocked', message: 'Карта заблокирована банком-эмитентом' };
  }

  const reference = `stub_${randomUUID()}`;
  charges.set(reference, { currency: req.currency, amountKopecks: req.amountKopecks, refundedKopecks: 0 });
  return { success: true, reference };
}
