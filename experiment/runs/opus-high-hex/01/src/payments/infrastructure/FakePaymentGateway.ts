import { randomUUID } from 'node:crypto';
import type { CardPaymentGateway, ChargeRequest, ChargeResult } from '../application/ports';

/**
 * Заглушка карточного эквайринга. Детерминированные тестовые карты:
 *   номер оканчивается на 0002 -> отказ "card_declined";
 *   номер оканчивается на 9995 -> отказ "insufficient_funds";
 *   любая другая валидная карта -> успешное списание.
 * Повтор с тем же ключом идемпотентности возвращает прежний результат.
 */
export class FakePaymentGateway implements CardPaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();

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
    }
    this.processed.set(request.idempotencyKey, result);
    return result;
  }
}
