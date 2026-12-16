import {
  ChargeResult,
  PaymentProcessor,
  ProcessPaymentRequest,
  ProcessRefundRequest,
  RefundResult,
} from '../../application/ports';
import { StubPayPalClient } from './StubPayPalClient';

/**
 * PayPal принимает суммы строкой в основных единицах валюты ("12.34"), у нас - целое число минимальных единиц.
 * Преобразование верно для валют с двумя знаками после запятой (RUB, USD, EUR).
 */
export function kopecksToPayPalValue(kopecks: number): string {
  const whole = Math.floor(kopecks / 100);
  const fraction = String(kopecks % 100).padStart(2, '0');
  return `${whole}.${fraction}`;
}

/**
 * Адаптер способа оплаты «PayPal»: переводит общий запрос на оплату в двухшаговый PayPal-сценарий
 * (create order -> capture) и результат PayPal - обратно в общий ChargeResult.
 */
export class PayPalProcessor implements PaymentProcessor {
  readonly method = 'paypal' as const;

  constructor(private readonly client: StubPayPalClient) {}

  async process(request: ProcessPaymentRequest): Promise<ChargeResult> {
    const { instrument } = request;
    if (instrument.method !== 'paypal') throw new Error('PayPalProcessor received a non-PayPal instrument');

    const order = await this.client.createOrder({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: request.paymentId,
          amount: { currency_code: request.currency, value: kopecksToPayPalValue(request.amountKopecks) },
        },
      ],
    });
    const captured = await this.client.captureOrder(order.id, instrument.payerEmail);

    if (captured.status === 'COMPLETED' && captured.capture_id) {
      return { approved: true, transactionId: captured.capture_id };
    }
    return { approved: false, reason: `PayPal declined the payment: ${captured.status_details?.reason ?? captured.status}` };
  }

  /** Возврат через PayPal: transactionId платежа - это capture_id, полученный при списании. */
  async refund(request: ProcessRefundRequest): Promise<RefundResult> {
    const refund = await this.client.refundCapture(request.transactionId, {
      amount: { currency_code: request.currency, value: kopecksToPayPalValue(request.amountKopecks) },
      // Причина отмены видна плательщику в PayPal; поле note_to_payer ограничено 255 символами
      note_to_payer: request.reason.slice(0, 255),
    });
    if (refund.status === 'COMPLETED') return { succeeded: true, providerRefundId: refund.id };
    return { succeeded: false, reason: `PayPal declined the refund: ${refund.status_details?.reason ?? refund.status}` };
  }
}
