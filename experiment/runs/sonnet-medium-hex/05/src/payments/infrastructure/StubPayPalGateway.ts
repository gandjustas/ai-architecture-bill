import { randomUUID } from 'node:crypto';
import { Currency } from '../../shared/domain/currency';
import { PayPalGateway } from '../application/ports/ports';

/**
 * Заглушка PayPal (в памяти, без сети). Плательщики с email, начинающимся на "decline",
 * получают отказ при capture; остальные — успех.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly orders = new Map<string, { payerEmail: string }>();

  async createOrder(req: { amountKopecks: number; currency: Currency; reference: string; payerEmail: string }) {
    const paypalOrderId = `PP-${randomUUID()}`;
    this.orders.set(paypalOrderId, { payerEmail: req.payerEmail });
    return { paypalOrderId };
  }

  async captureOrder(paypalOrderId: string) {
    const o = this.orders.get(paypalOrderId);
    this.orders.delete(paypalOrderId);
    if (!o) return { status: 'DECLINED' as const, reason: 'unknown_paypal_order' };
    if (o.payerEmail.startsWith('decline')) return { status: 'DECLINED' as const, reason: 'payer_action_required' };
    return { status: 'COMPLETED' as const, captureId: `CAP-${randomUUID()}` };
  }

  async refundCapture(_captureId: string, _amountKopecks: number, _currency: Currency) {
    return { status: 'COMPLETED' as const, refundId: `REF-${randomUUID()}` };
  }
}
