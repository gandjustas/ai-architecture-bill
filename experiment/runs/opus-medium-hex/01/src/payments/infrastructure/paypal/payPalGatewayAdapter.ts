import { Money } from '../../../shared/domain/money';
import {
  PayPalCaptureResult,
  PayPalCheckout,
  PayPalCheckoutRequest,
  PayPalGateway,
} from '../../application/ports';
import { PayPalApiClient, PayPalApiError } from './payPalApi';

/** Копейки → десятичная строка PayPal: 399800 → "3998.00". */
export function toPayPalValue(amount: Money): string {
  const rubles = Math.floor(amount.kopecks / 100);
  const kopecks = amount.kopecks % 100;
  return `${rubles}.${kopecks.toString().padStart(2, '0')}`;
}

const DECLINE_REASONS: Record<string, string> = {
  INSTRUMENT_DECLINED: 'PayPal отклонил источник оплаты',
  PAYER_ACTION_REQUIRED: 'покупатель не подтвердил оплату в PayPal',
  ORDER_NOT_APPROVED: 'покупатель не подтвердил оплату в PayPal',
  ORDER_ALREADY_CAPTURED: 'платёж PayPal уже был проведён',
};

/**
 * Исходящий адаптер: переводит наш порт PayPalGateway в API PayPal
 * и ошибки PayPal — в доменные результаты.
 */
export class PayPalGatewayAdapter implements PayPalGateway {
  constructor(
    private readonly api: PayPalApiClient,
    private readonly currency: string = 'RUB',
  ) {}

  async createCheckout(request: PayPalCheckoutRequest): Promise<PayPalCheckout> {
    const order = await this.api.createOrder({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: request.reference,
          description: request.description,
          amount: { currency_code: this.currency, value: toPayPalValue(request.amount) },
        },
      ],
      application_context: { return_url: request.returnUrl, cancel_url: request.cancelUrl, user_action: 'PAY_NOW' },
    });
    const approve = order.links.find((link) => link.rel === 'approve');
    if (!approve) {
      throw new Error(`PayPal не вернул ссылку для подтверждения заказа ${order.id}`);
    }
    return { checkoutId: order.id, approvalUrl: approve.href };
  }

  async capture(checkoutId: string): Promise<PayPalCaptureResult> {
    try {
      const response = await this.api.captureOrder(checkoutId);
      const capture = response.purchase_units[0]?.payments.captures[0];
      if (response.status !== 'COMPLETED' || !capture || capture.status !== 'COMPLETED') {
        return { completed: false, reason: 'PayPal не подтвердил списание' };
      }
      return { completed: true, transactionId: capture.id };
    } catch (error) {
      if (error instanceof PayPalApiError && error.httpStatus === 422) {
        return { completed: false, reason: DECLINE_REASONS[error.issue] ?? `ошибка PayPal ${error.issue}` };
      }
      throw error; // сетевые/технические ошибки — не отказ, а сбой
    }
  }
}
