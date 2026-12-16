import { randomUUID } from 'crypto';

/**
 * Заглушка PayPal. API намеренно повторяет форму PayPal Orders v2 и не похож на карточный шлюз:
 *  1. createOrder — создаёт заказ в PayPal, возвращает ссылку `approve` для покупателя;
 *  2. покупатель подтверждает оплату на стороне PayPal (в заглушке — approve());
 *  3. captureOrder — списывает деньги.
 * Суммы в PayPal передаются десятичной строкой ("1234.50"), а не копейками.
 *
 * Тестовое поведение: если покупатель подтвердил оплату с email на @declined.test,
 * capture завершается отказом.
 */

export type PayPalOrderStatus = 'CREATED' | 'APPROVED' | 'COMPLETED' | 'VOIDED';

export interface PayPalLink {
  href: string;
  rel: 'approve';
  method: 'GET' | 'POST';
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: Array<{
    reference_id: string;
    description?: string;
    amount: { currency_code: 'RUB'; value: string };
  }>;
  application_context?: { return_url?: string; cancel_url?: string };
}

export interface PayPalOrder {
  id: string;
  status: PayPalOrderStatus;
  links: PayPalLink[];
}

export interface PayPalCaptureResponse {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  payer?: { email_address: string };
  purchase_units: Array<{
    reference_id: string;
    payments: {
      captures: Array<{
        id: string;
        status: 'COMPLETED' | 'DECLINED';
        amount: { currency_code: 'RUB'; value: string };
      }>;
    };
  }>;
}

export class PayPalApiError extends Error {
  constructor(
    public readonly code: 'ORDER_NOT_APPROVED' | 'RESOURCE_NOT_FOUND' | 'ORDER_VOIDED',
    message: string,
  ) {
    super(message);
  }
}

/** POST /v2/payments/captures/{capture_id}/refund */
export interface PayPalRefundRequest {
  amount: { currency_code: 'RUB'; value: string };
  note_to_payer?: string;
}

export interface PayPalRefundResponse {
  id: string;
  status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED';
  amount: { currency_code: 'RUB'; value: string };
}

export interface PayPalClient {
  createOrder(request: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder>;
  captureOrder(paypalOrderId: string, requestId: string): Promise<PayPalCaptureResponse>;
  voidOrder(paypalOrderId: string): Promise<void>;
  refundCapture(captureId: string, request: PayPalRefundRequest, requestId: string): Promise<PayPalRefundResponse>;
}

/** Копейки -> десятичная строка PayPal. */
export function kopecksToPayPalValue(kopecks: number): string {
  const rub = Math.trunc(kopecks / 100);
  const kop = kopecks % 100;
  return `${rub}.${String(kop).padStart(2, '0')}`;
}

/** Десятичная строка PayPal -> копейки. */
export function payPalValueToKopecks(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error(`Invalid PayPal amount: ${value}`);
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

interface StubOrder {
  id: string;
  status: PayPalOrderStatus;
  request: PayPalCreateOrderRequest;
  payerEmail?: string;
  capture?: PayPalCaptureResponse;
}

export class StubPayPalClient implements PayPalClient {
  private readonly orders = new Map<string, StubOrder>();
  private readonly createdByRequestId = new Map<string, string>();

  constructor(private readonly publicBaseUrl: string) {}

  async createOrder(request: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder> {
    const existingId = this.createdByRequestId.get(requestId);
    if (existingId) return this.toOrder(this.orders.get(existingId)!);

    const id = `PP-${randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase()}`;
    const order: StubOrder = { id, status: 'CREATED', request };
    this.orders.set(id, order);
    this.createdByRequestId.set(requestId, id);
    return this.toOrder(order);
  }

  async captureOrder(paypalOrderId: string, _requestId: string): Promise<PayPalCaptureResponse> {
    const order = this.orders.get(paypalOrderId);
    if (!order) throw new PayPalApiError('RESOURCE_NOT_FOUND', 'PayPal order not found');
    if (order.capture) return order.capture; // идемпотентно
    if (order.status === 'VOIDED') throw new PayPalApiError('ORDER_VOIDED', 'PayPal order was voided');
    if (order.status !== 'APPROVED') throw new PayPalApiError('ORDER_NOT_APPROVED', 'Payer has not approved the order');

    const declined = order.payerEmail?.endsWith('@declined.test') ?? false;
    const status = declined ? 'DECLINED' : 'COMPLETED';
    const unit = order.request.purchase_units[0];
    order.capture = {
      id: order.id,
      status,
      payer: order.payerEmail ? { email_address: order.payerEmail } : undefined,
      purchase_units: [
        {
          reference_id: unit.reference_id,
          payments: {
            captures: [{ id: `CAP-${randomUUID().slice(0, 13).toUpperCase()}`, status, amount: unit.amount }],
          },
        },
      ],
    };
    if (!declined) order.status = 'COMPLETED';
    return order.capture;
  }

  async voidOrder(paypalOrderId: string): Promise<void> {
    const order = this.orders.get(paypalOrderId);
    if (order && order.status !== 'COMPLETED') order.status = 'VOIDED';
  }

  private readonly refundsByRequestId = new Map<string, PayPalRefundResponse>();

  async refundCapture(
    captureId: string,
    request: PayPalRefundRequest,
    requestId: string,
  ): Promise<PayPalRefundResponse> {
    const previous = this.refundsByRequestId.get(requestId);
    if (previous) return previous;
    if (!captureId.startsWith('CAP-')) throw new PayPalApiError('RESOURCE_NOT_FOUND', 'Capture not found');
    const response: PayPalRefundResponse = {
      id: `RF-${randomUUID().slice(0, 13).toUpperCase()}`,
      status: 'COMPLETED',
      amount: request.amount,
    };
    this.refundsByRequestId.set(requestId, response);
    return response;
  }

  /** Только для заглушки: имитирует подтверждение оплаты покупателем на сайте PayPal. */
  approve(paypalOrderId: string, payerEmail: string): PayPalOrder {
    const order = this.orders.get(paypalOrderId);
    if (!order) throw new PayPalApiError('RESOURCE_NOT_FOUND', 'PayPal order not found');
    if (order.status === 'CREATED') {
      order.status = 'APPROVED';
      order.payerEmail = payerEmail;
    }
    return this.toOrder(order);
  }

  private toOrder(order: StubOrder): PayPalOrder {
    return {
      id: order.id,
      status: order.status,
      // В реальном PayPal approve-ссылка ведёт на страницу PayPal; здесь — на эндпоинт заглушки.
      links: [{ rel: 'approve', method: 'POST', href: `${this.publicBaseUrl}/stub/paypal/orders/${order.id}/approve` }],
    };
  }
}

export const paypalClient = new StubPayPalClient(process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000');
