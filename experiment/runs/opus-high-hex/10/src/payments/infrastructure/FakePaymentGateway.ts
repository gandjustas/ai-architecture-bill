import { randomUUID } from 'node:crypto';
import type {
  CardPaymentGateway,
  CardRefundRequest,
  ChargeRequest,
  ChargeResult,
  RefundResult,
} from '../application/ports';

/**
 * Заглушка карточного эквайринга. Детерминированные тестовые карты:
 *   номер оканчивается на 0002 -> отказ "card_declined";
 *   номер оканчивается на 9995 -> отказ "insufficient_funds";
 *   любая другая валидная карта -> успешное списание.
 * Возврат проходит для любого списания с префиксом fake_ (в том числе сделанного до
 * перезапуска процесса): частичный или полный, несколько раз, но в сумме не больше
 * списанного и только в валюте списания.
 * Повтор с тем же ключом идемпотентности возвращает прежний результат.
 */
export class FakePaymentGateway implements CardPaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();
  private readonly charged = new Map<string, { amountMinor: number; currency: string }>();
  private readonly refunds = new Map<string, RefundResult>();
  private readonly refundedMinor = new Map<string, number>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const previous = this.processed.get(request.idempotencyKey);
    if (previous) return previous;

    let result: ChargeResult;
    if (request.card.last4 === '0002') {
      result = { status: 'declined', reason: 'card_declined' };
    } else if (request.card.last4 === '9995') {
      result = { status: 'declined', reason: 'insufficient_funds' };
    } else {
      result = { status: 'succeeded', transactionId: `fake_${randomUUID()}` };
      this.charged.set(result.transactionId, { amountMinor: request.amountMinor, currency: request.currency });
    }
    this.processed.set(request.idempotencyKey, result);
    return result;
  }

  async refund(request: CardRefundRequest): Promise<RefundResult> {
    const previous = this.refunds.get(request.idempotencyKey);
    if (previous) return previous;

    let result: RefundResult;
    const charge = this.charged.get(request.transactionId);
    const alreadyRefunded = this.refundedMinor.get(request.transactionId) ?? 0;
    if (!request.transactionId.startsWith('fake_')) {
      result = { status: 'failed', reason: 'unknown_transaction' };
    } else if (request.amountMinor <= 0) {
      result = { status: 'failed', reason: 'invalid_amount' };
    } else if (charge !== undefined && request.currency !== charge.currency) {
      result = { status: 'failed', reason: 'currency_mismatch' };
    } else if (charge !== undefined && alreadyRefunded >= charge.amountMinor) {
      result = { status: 'failed', reason: 'already_refunded' };
    } else if (charge !== undefined && alreadyRefunded + request.amountMinor > charge.amountMinor) {
      result = { status: 'failed', reason: 'amount_exceeds_charge' };
    } else {
      result = { status: 'succeeded', refundId: `fake_re_${randomUUID()}` };
      this.refundedMinor.set(request.transactionId, alreadyRefunded + request.amountMinor);
    }
    this.refunds.set(request.idempotencyKey, result);
    return result;
  }
}
