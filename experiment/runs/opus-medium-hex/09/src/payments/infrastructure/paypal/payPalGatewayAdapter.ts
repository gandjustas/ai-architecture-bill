import { MINOR_UNITS_PER_MAJOR } from '../../../shared/domain/currency';
import { Money } from '../../../shared/domain/money';
import {
  PayPalCaptureResult,
  PayPalCheckout,
  PayPalCheckoutRequest,
  PayPalGateway,
  ProviderRefundRequest,
  ProviderRefundResult,
} from '../../application/ports';
import { PayPalApiClient, PayPalApiError, PayPalMoney } from './payPalApi';

/** Минимальные единицы → десятичная строка PayPal: 399800 → "3998.00". */
export function toPayPalValue(amount: Money): string {
  const perMajor = MINOR_UNITS_PER_MAJOR[amount.currency];
  const digits = Math.round(Math.log10(perMajor));
  const major = Math.floor(amount.amountMinor / perMajor);
  const minor = amount.amountMinor % perMajor;
  return digits === 0 ? `${major}` : `${major}.${minor.toString().padStart(digits, '0')}`;
}

/** Сумма в формате PayPal — всегда в валюте заказа (ISO-код совпадает с нашим). */
function toPayPalMoney(amount: Money): PayPalMoney {
  return { currency_code: amount.currency, value: toPayPalValue(amount) };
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
  constructor(private readonly api: PayPalApiClient) {}

  async createCheckout(request: PayPalCheckoutRequest): Promise<PayPalCheckout> {
    const order = await this.api.createOrder({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: request.reference,
          description: request.description,
          amount: toPayPalMoney(request.amount),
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

  async refund(request: ProviderRefundRequest): Promise<ProviderRefundResult> {
    try {
      const refund = await this.api.refundCapture(
        request.transactionId,
        {
          amount: toPayPalMoney(request.amount),
          note_to_payer: request.reason,
        },
        request.idempotencyKey,
      );
      if (refund.status === 'COMPLETED' || refund.status === 'PENDING') {
        // PENDING у PayPal означает, что возврат принят и будет зачислен позже.
        return { approved: true, refundId: refund.id };
      }
      return { approved: false, reason: `PayPal вернул статус возврата ${refund.status}` };
    } catch (error) {
      if (error instanceof PayPalApiError && (error.httpStatus === 422 || error.httpStatus === 404)) {
        return { approved: false, reason: `ошибка PayPal ${error.issue}` };
      }
      throw error;
    }
  }
}
