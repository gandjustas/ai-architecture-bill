import { randomUUID } from 'node:crypto';
import {
  PayPalApiError,
  type PayPalAmount,
  type PayPalCaptureOrderResponse,
  type PayPalCreateOrderRequest,
  type PayPalOrder,
  type PayPalOrdersApi,
  type PayPalRefund,
  type PayPalRefundCaptureRequest,
} from './PayPalOrdersApi';

interface SandboxOrder {
  order: PayPalOrder;
  request: PayPalCreateOrderRequest;
  payer: { email: string; payerId: string } | null;
  declineOnCapture: boolean;
  capture: { requestId: string; response: PayPalCaptureOrderResponse } | null;
}

const AMOUNT_RE = /^\d+\.\d{2}$/;

/** Валюты, которые принимает sandbox (у всех две цифры после запятой). */
const SUPPORTED_CURRENCIES = new Set(['RUB', 'USD', 'EUR']);

function paypalId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
}

/**
 * Заглушка PayPal (sandbox) в памяти процесса. Ведёт себя как PayPal Orders v2:
 * заказ нужно подтвердить по ссылке approve (см. sandboxRoutes), иначе capture
 * вернёт 422 ORDER_NOT_APPROVED. Подтверждение с action=decline имитирует отказ
 * источника средств (422 INSTRUMENT_DECLINED при capture).
 */
export class FakePayPalApi implements PayPalOrdersApi {
  private readonly orders = new Map<string, SandboxOrder>();
  private readonly createRequests = new Map<string, string>();
  /** refundedCents — сколько уже возвращено по capture (в сотых долях, как value в PayPal). */
  private readonly captures = new Map<string, { amount: PayPalAmount; refundedCents: number }>();
  private readonly refundRequests = new Map<string, PayPalRefund>();

  /** @param sandboxBaseUrl публичный адрес sandbox-роутов, например http://localhost:3000/paypal-sandbox */
  constructor(private readonly sandboxBaseUrl: string) {}

  async createOrder(request: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder> {
    const existingId = this.createRequests.get(requestId);
    if (existingId) return structuredClone(this.get(existingId).order);

    const unit = request.purchase_units[0];
    if (request.intent !== 'CAPTURE' || request.purchase_units.length !== 1 || !unit) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INVALID_PARAMETER_VALUE');
    }
    if (!AMOUNT_RE.test(unit.amount.value) || Number(unit.amount.value) <= 0) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INVALID_PARAMETER_VALUE');
    }
    if (!SUPPORTED_CURRENCIES.has(unit.amount.currency_code)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'CURRENCY_NOT_SUPPORTED');
    }

    const id = paypalId();
    const order: PayPalOrder = {
      id,
      status: 'CREATED',
      links: [
        { href: `${this.sandboxBaseUrl}/v2/checkout/orders/${id}`, rel: 'self', method: 'GET' },
        { href: `${this.sandboxBaseUrl}/checkoutnow?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `${this.sandboxBaseUrl}/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
    this.orders.set(id, { order, request, payer: null, declineOnCapture: false, capture: null });
    this.createRequests.set(requestId, id);
    return structuredClone(order);
  }

  async captureOrder(orderId: string, requestId: string): Promise<PayPalCaptureOrderResponse> {
    const stored = this.get(orderId);
    if (stored.capture) {
      if (stored.capture.requestId === requestId) return structuredClone(stored.capture.response);
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_ALREADY_CAPTURED');
    }
    if (stored.order.status !== 'APPROVED' || !stored.payer) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_NOT_APPROVED');
    }
    if (stored.declineOnCapture) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INSTRUMENT_DECLINED');
    }

    const unit = stored.request.purchase_units[0]!;
    stored.order.status = 'COMPLETED';
    const response: PayPalCaptureOrderResponse = {
      id: orderId,
      status: 'COMPLETED',
      payer: { email_address: stored.payer.email, payer_id: stored.payer.payerId },
      purchase_units: [
        {
          reference_id: unit.reference_id,
          payments: { captures: [{ id: paypalId(), status: 'COMPLETED', amount: { ...unit.amount } }] },
        },
      ],
    };
    stored.capture = { requestId, response };
    const capture = response.purchase_units[0]!.payments.captures[0]!;
    this.captures.set(capture.id, { amount: { ...capture.amount }, refundedCents: 0 });
    return structuredClone(response);
  }

  /**
   * Возврат по capture: частичный или полный, несколько раз, в сумме не больше списанного.
   * Неизвестный capture (например, после перезапуска заглушки) считается существующим —
   * sandbox не хранит данные между запусками.
   */
  async refundCapture(captureId: string, request: PayPalRefundCaptureRequest, requestId: string): Promise<PayPalRefund> {
    const previous = this.refundRequests.get(requestId);
    if (previous) return structuredClone(previous);

    if (!AMOUNT_RE.test(request.amount.value) || Number(request.amount.value) <= 0) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INVALID_PARAMETER_VALUE');
    }
    const cents = (value: string) => Number(value.replace('.', ''));
    const capture = this.captures.get(captureId);
    if (capture && capture.refundedCents >= cents(capture.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'CAPTURE_FULLY_REFUNDED');
    }
    // Возврат возможен только в валюте исходного списания.
    if (capture && request.amount.currency_code !== capture.amount.currency_code) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'REFUND_CURRENCY_MISMATCH');
    }
    if (capture && capture.refundedCents + cents(request.amount.value) > cents(capture.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'REFUND_AMOUNT_EXCEEDED');
    }
    if (capture) capture.refundedCents += cents(request.amount.value);

    const refund: PayPalRefund = { id: paypalId(), status: 'COMPLETED', amount: { ...request.amount } };
    this.refundRequests.set(requestId, refund);
    return structuredClone(refund);
  }

  /** Действие покупателя на странице PayPal: подтвердить оплату. Возвращает URL возврата в магазин. */
  approve(orderId: string, options: { payerEmail: string; declineOnCapture: boolean }): string {
    const stored = this.get(orderId);
    if (stored.order.status !== 'CREATED' && stored.order.status !== 'APPROVED') {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_CANNOT_BE_APPROVED');
    }
    stored.order.status = 'APPROVED';
    stored.payer = { email: options.payerEmail, payerId: paypalId().slice(0, 13) };
    stored.declineOnCapture = options.declineOnCapture;
    return this.redirect(stored.request.application_context.return_url, orderId, stored.payer.payerId);
  }

  /** Действие покупателя на странице PayPal: отказаться от оплаты. Возвращает URL отмены в магазине. */
  cancel(orderId: string): string {
    const stored = this.get(orderId);
    return this.redirect(stored.request.application_context.cancel_url, orderId);
  }

  private redirect(baseUrl: string, token: string, payerId?: string): string {
    const url = new URL(baseUrl);
    url.searchParams.set('token', token);
    if (payerId) url.searchParams.set('PayerID', payerId);
    return url.toString();
  }

  private get(orderId: string): SandboxOrder {
    const stored = this.orders.get(orderId);
    if (!stored) throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', 'INVALID_RESOURCE_ID');
    return stored;
  }
}
