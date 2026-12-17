import { randomUUID } from 'crypto';
import { PaymentGateway, GatewayChargeInput, GatewayResult, GatewayRefundInput } from '../../contexts/payments/application/ports';
import { isCurrency } from '../../shared/currency';

/**
 * Infrastructure: заглушка карточного платёжного шлюза.
 * Не обращается к внешним системам, эмулирует задержку и правила:
 *  - карта из 16 цифр, кроме тестовой «4000000000000002», считается успешной;
 *  - прочие номера отклоняются;
 *  - возврат (refund) выполняется, если по заказу есть не возвращённая успешная
 *    операция; каждая операция возвращается не более одного раза.
 */
export class StubPaymentGateway implements PaymentGateway {
  private readonly decliningTestCard = '4000000000000002';
  /** Эмуляция «внешней системы»: операции хранятся в памяти. */
  private readonly operations = new Map<
    string,
    { orderId: string; amountKopecks: number; currency: string; refunded: boolean }
  >();

  async charge(input: GatewayChargeInput): Promise<GatewayResult> {
    await this.delay();

    if (!isCurrency(input.currency)) {
      return { success: false, reason: 'Неподдерживаемая валюта' };
    }
    const digits = String(input.cardNumber ?? '').replace(/\D+/g, '');
    if (digits.length !== 16) {
      return { success: false, reason: 'Некорректный номер карты' };
    }
    if (digits === this.decliningTestCard) {
      return { success: false, reason: 'Карта отклонена (тестовая карта отказа)' };
    }
    if (input.amountKopecks <= 0) {
      return { success: false, reason: 'Некорректная сумма платежа' };
    }

    const transactionId = randomUUID();
    this.operations.set(transactionId, {
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      refunded: false,
    });
    return { success: true, transactionId };
  }

  async refund(input: GatewayRefundInput): Promise<GatewayResult> {
    await this.delay();

    if (!isCurrency(input.currency)) {
      return { success: false, reason: 'Неподдерживаемая валюта' };
    }
    const entry = this.findOperation(input);
    if (!entry) {
      return { success: false, reason: 'Операция у провайдера не найдена' };
    }
    if (entry.refunded) {
      return { success: false, reason: 'Средства по операции уже возвращены' };
    }
    if (entry.currency !== input.currency) {
      return { success: false, reason: 'Валюта возврата не совпадает с валютой операции' };
    }
    if (input.amountKopecks <= 0 || input.amountKopecks > entry.amountKopecks) {
      return { success: false, reason: 'Некорректная сумма возврата' };
    }
    entry.refunded = true;
    // Причина возврата фиксируется «внешней системой» (в заглушке — только лог).
    console.log(`[карточный шлюз] возврат по заказу ${input.orderId}, причина: ${input.reason ?? 'не указана'}`);
    return { success: true };
  }

  private findOperation(input: GatewayRefundInput) {
    for (const [id, op] of this.operations.entries()) {
      if (input.transactionId && id === input.transactionId) return op;
      if (!input.transactionId && op.orderId === input.orderId && !op.refunded) return op;
    }
    return undefined;
  }

  private async delay(): Promise<void> {
    // Эмуляция сетевой задержки шлюза.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
