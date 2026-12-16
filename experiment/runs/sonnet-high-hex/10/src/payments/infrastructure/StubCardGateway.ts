import {
  ChargeResult,
  PaymentProcessor,
  ProcessPaymentRequest,
  ProcessRefundRequest,
  RefundResult,
} from '../application/ports';

/**
 * Адаптер способа оплаты «карта» поверх заглушки карточного шлюза: внешних вызовов не делает.
 * Тестовые карты: 4000000000000002 - отказ банка, 4000000000009995 - недостаточно средств,
 * 4000000000000119 - ошибка шлюза; все остальные (например 4242424242424242) одобряются.
 */
export class StubCardGateway implements PaymentProcessor {
  readonly method = 'card' as const;

  async process(request: ProcessPaymentRequest): Promise<ChargeResult> {
    const { instrument } = request;
    if (instrument.method !== 'card') throw new Error('StubCardGateway received a non-card instrument');

    switch (instrument.number) {
      case '4000000000000002':
        return { approved: false, reason: 'Card declined by the issuer' };
      case '4000000000009995':
        return { approved: false, reason: 'Insufficient funds' };
      case '4000000000000119':
        throw new Error('Stub gateway failure');
      default:
        return { approved: true, transactionId: `card_${request.paymentId}` };
    }
  }

  /** Возврат на карту: заглушка всегда его проводит (причина в запросе есть, но шлюзу она не нужна). */
  async refund(request: ProcessRefundRequest): Promise<RefundResult> {
    return { succeeded: true, providerRefundId: `card_refund_${request.refundId}` };
  }
}
