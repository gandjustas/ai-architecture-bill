/**
 * Заглушка клиента PayPal Orders API. Намеренно повторяет «форму» настоящего API, а не карточного шлюза:
 * двухшаговый сценарий create order -> capture, суммы строкой в основных единицах валюты ("12.34"),
 * статусы и ссылки в стиле PayPal. Внешних вызовов не делает. Всё PayPal-специфичное остаётся в этой папке.
 */
import { randomUUID } from 'node:crypto';

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: { reference_id: string; amount: { currency_code: string; value: string } }[];
}

export interface PayPalOrder {
  id: string;
  status: 'CREATED' | 'COMPLETED' | 'DECLINED';
  links: { rel: 'approve' | 'capture'; href: string }[];
  /** Идентификатор списания, появляется после capture. */
  capture_id?: string;
  /** Причина отказа, если status = DECLINED. */
  status_details?: { reason: string };
}

export interface PayPalRefund {
  id: string;
  status: 'COMPLETED' | 'FAILED';
  status_details?: { reason: string };
}

export class StubPayPalClient {
  private readonly orders = new Map<string, PayPalOrder>();
  private readonly refundedCaptures = new Set<string>();

  /**
   * Возврат списания (POST /v2/payments/captures/{id}/refund). Сумма - строкой в основных единицах валюты.
   * Повторный возврат того же capture отклоняется, как в настоящем API.
   */
  async refundCapture(
    captureId: string,
    body: { amount: { currency_code: string; value: string }; note_to_payer?: string },
  ): Promise<PayPalRefund> {
    if (!body.amount.value) throw new Error('PayPal stub: refund amount is required');
    if (this.refundedCaptures.has(captureId)) {
      return { id: `REFUND-${randomUUID()}`, status: 'FAILED', status_details: { reason: 'CAPTURE_FULLY_REFUNDED' } };
    }
    this.refundedCaptures.add(captureId);
    return { id: `REFUND-${randomUUID()}`, status: 'COMPLETED' };
  }

  /** Шаг 1: создание заказа PayPal. Настоящий PayPal отдаёт ссылку approve, по которой плательщик подтверждает платёж. */
  async createOrder(request: PayPalCreateOrderRequest): Promise<PayPalOrder> {
    if (request.purchase_units.length === 0) throw new Error('PayPal stub: purchase_units is empty');
    const id = `PPORDER-${randomUUID()}`;
    const order: PayPalOrder = {
      id,
      status: 'CREATED',
      links: [
        { rel: 'approve', href: `https://paypal.stub/checkout?token=${id}` },
        { rel: 'capture', href: `https://paypal.stub/v2/checkout/orders/${id}/capture` },
      ],
    };
    this.orders.set(id, order);
    return order;
  }

  /**
   * Шаг 2: списание после подтверждения плательщиком. В заглушке подтверждение считается выданным сразу.
   * Тестовые плательщики: declined@paypal.test - отказ, error@paypal.test - сбой API; остальные успешны.
   */
  async captureOrder(orderId: string, payerEmail: string): Promise<PayPalOrder> {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`PayPal stub: unknown order ${orderId}`);
    if (order.status !== 'CREATED') throw new Error(`PayPal stub: order ${orderId} is already ${order.status}`);

    if (payerEmail === 'error@paypal.test') throw new Error('PayPal stub: API failure');

    const result: PayPalOrder =
      payerEmail === 'declined@paypal.test'
        ? { ...order, status: 'DECLINED', status_details: { reason: 'INSTRUMENT_DECLINED' } }
        : { ...order, status: 'COMPLETED', capture_id: `CAP-${randomUUID()}` };
    this.orders.set(orderId, result);
    return result;
  }
}
