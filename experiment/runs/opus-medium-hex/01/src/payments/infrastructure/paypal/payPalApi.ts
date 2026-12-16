/**
 * Модель внешнего API PayPal (в духе Orders API v2) и его заглушка.
 * Типы намеренно повторяют «чужой» формат: суммы строками, snake_case, ссылки links[].
 * Реальный HTTP-клиент PayPal реализовал бы тот же интерфейс PayPalApiClient.
 */
import { randomUUID } from 'node:crypto';

export interface PayPalMoney {
  currency_code: string;
  /** Десятичная строка, например "3998.00". */
  value: string;
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: { reference_id: string; description?: string; amount: PayPalMoney }[];
  application_context: { return_url: string; cancel_url: string; user_action?: 'PAY_NOW' };
}

export interface PayPalLink {
  href: string;
  rel: 'self' | 'approve' | 'capture';
  method: 'GET' | 'POST';
}

export interface PayPalOrder {
  id: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  links: PayPalLink[];
}

export interface PayPalCaptureResponse {
  id: string;
  status: 'COMPLETED';
  purchase_units: { payments: { captures: { id: string; status: 'COMPLETED' | 'DECLINED' }[] } }[];
}

/** Ошибка API PayPal: name — общий тип, details[].issue — конкретная причина. */
export class PayPalApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly errorName: string,
    public readonly issue: string,
  ) {
    super(`${errorName}: ${issue}`);
    this.name = 'PayPalApiError';
  }
}

export interface PayPalApiClient {
  createOrder(request: PayPalCreateOrderRequest): Promise<PayPalOrder>;
  captureOrder(orderId: string): Promise<PayPalCaptureResponse>;
}

/**
 * Заглушка PayPal (sandbox).
 * - Покупатель считается подтвердившим оплату сразу (как при auto-approve в песочнице).
 * - Сумма больше 100 000.00 → отказ INSTRUMENT_DECLINED при capture.
 * - Повторный capture → ORDER_ALREADY_CAPTURED; неизвестный id → RESOURCE_NOT_FOUND.
 */
export class FakePayPalApi implements PayPalApiClient {
  static readonly DECLINE_ABOVE = 100_000;

  private readonly orders = new Map<string, { status: PayPalOrder['status']; value: number }>();

  async createOrder(request: PayPalCreateOrderRequest): Promise<PayPalOrder> {
    const unit = request.purchase_units[0];
    if (!unit || !/^\d+\.\d{2}$/.test(unit.amount.value)) {
      throw new PayPalApiError(400, 'INVALID_REQUEST', 'INVALID_PARAMETER_VALUE');
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    this.orders.set(id, { status: 'APPROVED', value: Number(unit.amount.value) });
    return {
      id,
      status: 'CREATED',
      links: [
        { href: `https://api.sandbox.paypal.example/v2/checkout/orders/${id}`, rel: 'self', method: 'GET' },
        { href: `https://www.sandbox.paypal.example/checkoutnow?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `https://api.sandbox.paypal.example/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
  }

  async captureOrder(orderId: string): Promise<PayPalCaptureResponse> {
    const order = this.orders.get(orderId);
    if (!order) {
      throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', 'INVALID_RESOURCE_ID');
    }
    if (order.status === 'COMPLETED') {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_ALREADY_CAPTURED');
    }
    if (order.status !== 'APPROVED') {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_NOT_APPROVED');
    }
    if (order.value > FakePayPalApi.DECLINE_ABOVE) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INSTRUMENT_DECLINED');
    }
    order.status = 'COMPLETED';
    return {
      id: orderId,
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: `CAP-${randomUUID()}`, status: 'COMPLETED' }] } }],
    };
  }
}
