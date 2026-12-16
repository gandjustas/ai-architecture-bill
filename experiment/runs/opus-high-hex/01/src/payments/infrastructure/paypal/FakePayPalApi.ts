import { randomUUID } from 'node:crypto';
import {
  PayPalApiError,
  type PayPalCaptureOrderResponse,
  type PayPalCreateOrderRequest,
  type PayPalOrder,
  type PayPalOrdersApi,
} from './PayPalOrdersApi';

interface SandboxOrder {
  order: PayPalOrder;
  request: PayPalCreateOrderRequest;
  payer: { email: string; payerId: string } | null;
  declineOnCapture: boolean;
  capture: { requestId: string; response: PayPalCaptureOrderResponse } | null;
}

const AMOUNT_RE = /^\d+\.\d{2}$/;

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
    return structuredClone(response);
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
