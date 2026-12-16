import type {
  PayPalCaptureResult,
  PayPalCheckout,
  PayPalCheckoutRequest,
  PayPalGateway,
  PayPalRefundRequest,
  RefundResult,
} from '../../application/ports';
import { PayPalApiError, type PayPalOrdersApi } from './PayPalOrdersApi';

/** 123450 копеек -> "1234.50" (формат сумм PayPal). */
export function kopecksToPayPalAmount(kopecks: number): string {
  if (!Number.isSafeInteger(kopecks) || kopecks < 0) throw new Error(`Invalid amount: ${kopecks}`);
  return `${Math.floor(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')}`;
}

/**
 * Адаптер порта PayPalGateway к API PayPal: переводит копейки в десятичные строки,
 * достаёт ссылку подтверждения из links, превращает ошибки PayPal в результаты порта.
 */
export class PayPalGatewayAdapter implements PayPalGateway {
  constructor(private readonly api: PayPalOrdersApi) {}

  async createCheckout(request: PayPalCheckoutRequest): Promise<PayPalCheckout> {
    const order = await this.api.createOrder(
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: request.paymentId,
            description: request.description,
            amount: { currency_code: request.currency, value: kopecksToPayPalAmount(request.amountKopecks) },
          },
        ],
        application_context: {
          return_url: request.returnUrl,
          cancel_url: request.cancelUrl,
          user_action: 'PAY_NOW',
        },
      },
      request.paymentId,
    );
    const approve = order.links.find((link) => link.rel === 'approve');
    if (!approve) throw new Error(`PayPal order ${order.id} has no approval link`);
    return { checkoutId: order.id, approvalUrl: approve.href };
  }

  async capture(checkoutId: string, idempotencyKey: string): Promise<PayPalCaptureResult> {
    try {
      const response = await this.api.captureOrder(checkoutId, idempotencyKey);
      const capture = response.purchase_units[0]?.payments.captures[0];
      if (!capture) throw new Error(`PayPal capture of ${checkoutId} returned no capture`);
      if (capture.status !== 'COMPLETED') {
        return { status: 'declined', reason: `paypal_capture_${capture.status.toLowerCase()}` };
      }
      return { status: 'completed', captureId: capture.id, payerEmail: response.payer.email_address || null };
    } catch (error) {
      if (error instanceof PayPalApiError) {
        switch (error.issue) {
          case 'ORDER_NOT_APPROVED':
            return { status: 'not_approved' };
          case 'INSTRUMENT_DECLINED':
            return { status: 'declined', reason: 'paypal_instrument_declined' };
          case 'PAYER_ACTION_REQUIRED':
            return { status: 'not_approved' };
        }
      }
      throw error;
    }
  }

  async refund(request: PayPalRefundRequest): Promise<RefundResult> {
    try {
      const refund = await this.api.refundCapture(
        request.captureId,
        {
          amount: { currency_code: request.currency, value: kopecksToPayPalAmount(request.amountKopecks) },
          note_to_payer: request.noteToPayer,
        },
        request.idempotencyKey,
      );
      // PENDING у PayPal означает, что возврат принят и будет завершён провайдером.
      if (refund.status === 'COMPLETED' || refund.status === 'PENDING') {
        return { status: 'succeeded', refundId: refund.id };
      }
      return { status: 'failed', reason: `paypal_refund_${refund.status.toLowerCase()}` };
    } catch (error) {
      if (error instanceof PayPalApiError && error.httpStatus === 422) {
        return { status: 'failed', reason: `paypal_${error.issue.toLowerCase()}` };
      }
      throw error;
    }
  }
}
