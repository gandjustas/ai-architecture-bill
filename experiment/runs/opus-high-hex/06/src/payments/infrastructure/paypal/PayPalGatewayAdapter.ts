import type {
  PayPalCaptureResult,
  PayPalCheckout,
  PayPalCheckoutRequest,
  PayPalGateway,
  PayPalRefundRequest,
  RefundResult,
} from '../../application/ports';
import { MINOR_UNITS_PER_MAJOR, isCurrency, type Currency } from '../../../shared/domain/Currency';
import { PayPalApiError, type PayPalAmount, type PayPalOrdersApi } from './PayPalOrdersApi';

/** Ограничение PayPal на длину note_to_payer при возврате. */
export const PAYPAL_NOTE_TO_PAYER_MAX_LENGTH = 255;

function truncate(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

function fractionDigits(currency: Currency): number {
  return String(MINOR_UNITS_PER_MAJOR[currency]).length - 1;
}

/** Сумма в минимальных единицах -> десятичная строка PayPal: (123450, 'USD') -> "1234.50". */
export function toPayPalAmount(amountMinor: number, currency: Currency): PayPalAmount {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new Error(`Invalid amount: ${amountMinor}`);
  const digits = fractionDigits(currency);
  const units = MINOR_UNITS_PER_MAJOR[currency];
  const major = Math.floor(amountMinor / units);
  const value = digits === 0 ? String(major) : `${major}.${String(amountMinor % units).padStart(digits, '0')}`;
  return { currency_code: currency, value };
}

/** Десятичная строка PayPal -> минимальные единицы, без арифметики с плавающей точкой. */
export function fromPayPalAmount(amount: PayPalAmount): { amountMinor: number; currency: Currency } {
  if (!isCurrency(amount.currency_code)) throw new Error(`Unsupported PayPal currency: ${amount.currency_code}`);
  const currency = amount.currency_code;
  const digits = fractionDigits(currency);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.value);
  if (!match || (match[2] ?? '').length > digits) throw new Error(`Invalid PayPal amount: ${amount.value}`);
  const fraction = (match[2] ?? '').padEnd(digits, '0');
  const amountMinor = Number(match[1]) * MINOR_UNITS_PER_MAJOR[currency] + Number(fraction || '0');
  if (!Number.isSafeInteger(amountMinor)) throw new Error(`Invalid PayPal amount: ${amount.value}`);
  return { amountMinor, currency };
}

/**
 * Адаптер порта PayPalGateway к API PayPal: переводит суммы в минимальных единицах
 * в десятичные строки с кодом валюты и обратно, достаёт ссылку подтверждения из links,
 * превращает ошибки PayPal в результаты порта.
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
            amount: toPayPalAmount(request.amountMinor, request.currency),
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
      return {
        status: 'completed',
        captureId: capture.id,
        payerEmail: response.payer.email_address || null,
        ...fromPayPalAmount(capture.amount),
      };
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
          amount: toPayPalAmount(request.amountMinor, request.currency),
          note_to_payer: truncate(request.reason, PAYPAL_NOTE_TO_PAYER_MAX_LENGTH),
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
