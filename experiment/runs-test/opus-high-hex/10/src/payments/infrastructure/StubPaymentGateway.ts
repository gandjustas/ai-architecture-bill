import { randomUUID } from 'node:crypto';
import type { ChargeRequest, ChargeResult, PaymentGateway, RefundRequest, RefundResult } from '../application/ports';

/** Тестовые карты, на которых заглушка отказывает в оплате. */
export const DECLINING_TEST_CARDS: Readonly<Record<string, string>> = {
  '4000000000000002': 'card_declined',
  '4000000000009995': 'insufficient_funds',
};

/** Тестовая карта: оплата проходит, а возврат денег банк отклоняет. */
export const REFUND_FAILING_TEST_CARD = '4000000000000259';

interface Transaction {
  cardNumber: string;
  amountKopecks: number;
  currency: string;
  refundedKopecks: number;
}

/**
 * Заглушка карточного шлюза: одобряет любую валидную карту, кроме тестовых
 * «отказных». Идемпотентна по idempotencyKey. Состояние — в памяти процесса;
 * возврат по неизвестной ей транзакции (например, после перезапуска) одобряется.
 */
export class StubPaymentGateway implements PaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();
  private readonly refunds = new Map<string, RefundResult>();
  private readonly transactions = new Map<string, Transaction>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const previous = this.processed.get(request.idempotencyKey);
    if (previous) return previous;
    const declineReason = DECLINING_TEST_CARDS[request.card.number];
    const result: ChargeResult = declineReason
      ? { approved: false, reason: declineReason }
      : { approved: true, transactionId: `stub_${randomUUID()}` };
    if (result.approved) {
      this.transactions.set(result.transactionId, {
        cardNumber: request.card.number,
        amountKopecks: request.amountKopecks,
        currency: request.currency,
        refundedKopecks: 0,
      });
    }
    this.processed.set(request.idempotencyKey, result);
    return result;
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const previous = this.refunds.get(request.idempotencyKey);
    if (previous) return previous;
    const tx = this.transactions.get(request.transactionId);
    let result: RefundResult;
    if (tx?.cardNumber === REFUND_FAILING_TEST_CARD) {
      result = { approved: false, reason: 'refund_declined_by_issuer' };
    } else if (tx && tx.refundedKopecks >= tx.amountKopecks) {
      result = { approved: false, reason: 'already_refunded' };
    } else if (tx && request.currency !== tx.currency) {
      result = { approved: false, reason: 'currency_mismatch' };
    } else if (tx && request.amountKopecks > tx.amountKopecks - tx.refundedKopecks) {
      result = { approved: false, reason: 'amount_exceeds_charge' };
    } else {
      if (tx) tx.refundedKopecks += request.amountKopecks;
      result = { approved: true, refundId: `stub_refund_${randomUUID()}` };
    }
    this.refunds.set(request.idempotencyKey, result);
    return result;
  }
}
