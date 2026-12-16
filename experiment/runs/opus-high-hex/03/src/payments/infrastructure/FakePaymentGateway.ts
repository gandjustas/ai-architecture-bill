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
 * перезапуска процесса), но не больше одного раза, не больше списанной суммы
 * и только в валюте списания.
 * Повтор с тем же ключом идемпотентности возвращает прежний результат.
 */
export class FakePaymentGateway implements CardPaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();
  private readonly charged = new Map<string, { amountMinor: number; currency: string }>();
  private readonly refunds = new Map<string, RefundResult>();
  private readonly refundedTransactions = new Set<string>();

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
    if (!request.transactionId.startsWith('fake_')) {
      result = { status: 'failed', reason: 'unknown_transaction' };
    } else if (this.refundedTransactions.has(request.transactionId)) {
      result = { status: 'failed', reason: 'already_refunded' };
    } else if (charge !== undefined && request.currency !== charge.currency) {
      result = { status: 'failed', reason: 'currency_mismatch' };
    } else if (charge !== undefined && request.amountMinor > charge.amountMinor) {
      result = { status: 'failed', reason: 'amount_exceeds_charge' };
    } else {
      result = { status: 'succeeded', refundId: `fake_re_${randomUUID()}` };
      this.refundedTransactions.add(request.transactionId);
    }
    this.refunds.set(request.idempotencyKey, result);
    return result;
  }
}
