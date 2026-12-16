/**
 * Модель внешнего API PayPal (Orders v2) в его собственных терминах: суммы — десятичные
 * строки, intent CAPTURE, ссылки с rel=approve, статусы CREATED -> APPROVED -> COMPLETED,
 * ошибки в виде { name, details: [{ issue }] }. Ничего из этого не просачивается в
 * домен и use cases: перевод выполняет PayPalGatewayAdapter.
 */

export interface PayPalAmount {
  currency_code: string;
  /** Десятичная строка, например "1234.50". */
  value: string;
}

export interface PayPalLink {
  href: string;
  rel: 'self' | 'approve' | 'capture';
  method: 'GET' | 'POST';
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: Array<{
    reference_id: string;
    description?: string;
    amount: PayPalAmount;
  }>;
  application_context: {
    return_url: string;
    cancel_url: string;
    user_action?: 'CONTINUE' | 'PAY_NOW';
  };
}

export type PayPalOrderStatus = 'CREATED' | 'APPROVED' | 'COMPLETED' | 'VOIDED';

export interface PayPalOrder {
  id: string;
  status: PayPalOrderStatus;
  links: PayPalLink[];
}

export interface PayPalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED' | 'PENDING';
  amount: PayPalAmount;
}

export interface PayPalCaptureOrderResponse {
  id: string;
  status: PayPalOrderStatus;
  payer: { email_address: string; payer_id: string };
  purchase_units: Array<{
    reference_id: string;
    payments: { captures: PayPalCapture[] };
  }>;
}

/** Ошибка API PayPal: HTTP-статус, имя ошибки и код проблемы (issue). */
export class PayPalApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly errorName: string,
    readonly issue: string,
  ) {
    super(`PayPal API error ${httpStatus} ${errorName}: ${issue}`);
    this.name = 'PayPalApiError';
  }
}

/** POST /v2/payments/captures/{capture_id}/refund */
export interface PayPalRefundCaptureRequest {
  amount: PayPalAmount;
  note_to_payer?: string;
}

export interface PayPalRefund {
  id: string;
  status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED';
  amount: PayPalAmount;
}

/** Клиент API PayPal. requestId — заголовок PayPal-Request-Id (идемпотентность). */
export interface PayPalOrdersApi {
  createOrder(request: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder>;
  captureOrder(orderId: string, requestId: string): Promise<PayPalCaptureOrderResponse>;
  refundCapture(captureId: string, request: PayPalRefundCaptureRequest, requestId: string): Promise<PayPalRefund>;
}
