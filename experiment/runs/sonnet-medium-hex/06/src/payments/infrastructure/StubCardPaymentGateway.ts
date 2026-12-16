import { randomUUID } from 'node:crypto';
import { Currency } from '../../shared/domain/currency';
import { CardPaymentGateway } from '../application/ports/ports';
import { Card } from '../domain/Payment';

/**
 * Заглушка платёжного шлюза. Карты, оканчивающиеся на 0002, отклоняются
 * (недостаточно средств), остальные проходят успешно. Сеть не используется.
 */
export class StubCardPaymentGateway implements CardPaymentGateway {
  async charge(req: { amountKopecks: number; currency: Currency; card: Card; reference: string }) {
    if (req.card.last4 === '0002') return { success: false as const, reason: 'insufficient_funds' };
    return { success: true as const, transactionId: `stub_${randomUUID()}` };
  }

  async refund(_req: { transactionId: string; amountKopecks: number; currency: Currency }) {
    return { success: true as const, refundTransactionId: `stub_refund_${randomUUID()}` };
  }
}
