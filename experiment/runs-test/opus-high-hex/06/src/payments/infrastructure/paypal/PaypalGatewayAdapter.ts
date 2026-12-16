import type {
  CaptureResult,
  Checkout,
  CheckoutRequest,
  RefundRequest,
  RefundResult,
  WalletGateway,
} from '../../application/ports';
import { isCurrency } from '../../../shared/domain/money';
import { PaypalApiError, type StubPaypalApi } from './StubPaypalApi';

/**
 * Адаптер порта WalletGateway к API PayPal: переводит копейки в десятичные строки
 * и обратно, статусы и коды ошибок PayPal — в результаты нашего порта.
 */
export class PaypalGatewayAdapter implements WalletGateway {
  constructor(private readonly api: Pick<StubPaypalApi, 'createOrder' | 'captureOrder' | 'refundCapture'>) {}

  async createCheckout(request: CheckoutRequest): Promise<Checkout> {
    const order = await this.api.createOrder(
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: request.reference,
            description: request.description,
            amount: { currency_code: request.currency, value: kopecksToDecimal(request.amountKopecks) },
          },
        ],
        application_context: { return_url: request.returnUrl, cancel_url: request.cancelUrl },
      },
      request.idempotencyKey,
    );
    const approve = order.links.find((l) => l.rel === 'approve');
    if (!approve) throw new Error(`PayPal order ${order.id} has no approve link`);
    return { providerReference: order.id, approvalUrl: approve.href };
  }

  async capture(providerReference: string, idempotencyKey: string): Promise<CaptureResult> {
    try {
      const order = await this.api.captureOrder(providerReference, idempotencyKey);
      const capture = order.purchase_units[0]?.payments?.captures[0];
      if (order.status !== 'COMPLETED' || !capture || capture.status !== 'COMPLETED') {
        return { status: 'declined', reason: 'capture_not_completed' };
      }
      if (!isCurrency(capture.amount.currency_code)) {
        throw new Error(`PayPal returned unsupported currency ${capture.amount.currency_code}`);
      }
      return {
        status: 'completed',
        transactionId: capture.id,
        amountKopecks: decimalToKopecks(capture.amount.value),
        currency: capture.amount.currency_code,
      };
    } catch (error) {
      if (error instanceof PaypalApiError) {
        if (error.issue === 'ORDER_NOT_APPROVED') return { status: 'not_approved' };
        if (error.issue === 'INSTRUMENT_DECLINED') return { status: 'declined', reason: 'paypal_instrument_declined' };
        if (error.issue === 'RESOURCE_NOT_FOUND') return { status: 'declined', reason: 'paypal_order_not_found' };
      }
      throw error;
    }
  }

  /** Возврат в PayPal делается по идентификатору capture (наш transactionId). */
  async refund(request: RefundRequest): Promise<RefundResult> {
    try {
      const refund = await this.api.refundCapture(
        request.transactionId,
        { amount: { currency_code: request.currency, value: kopecksToDecimal(request.amountKopecks) }, note_to_payer: request.reason },
        request.idempotencyKey,
      );
      if (refund.status !== 'COMPLETED') return { approved: false, reason: 'paypal_refund_not_completed' };
      return { approved: true, refundId: refund.id };
    } catch (error) {
      if (error instanceof PaypalApiError && (error.httpStatus === 404 || error.httpStatus === 422)) {
        return { approved: false, reason: `paypal_${error.issue.toLowerCase()}` };
      }
      throw error;
    }
  }
}

export function kopecksToDecimal(kopecks: number): string {
  return `${Math.floor(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')}`;
}

export function decimalToKopecks(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`Invalid PayPal amount: ${value}`);
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}
