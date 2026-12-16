import { Failure, positive, type Currency } from '../shared';
import type { PaymentChoice, Payments, PaymentHistory, PaymentSummary } from './api';
import type { Actor } from '../users/api';

export interface PaymentHistoryRepository {
  list(region: string): Promise<PaymentSummary[]>;
}

export class ViewPayments implements PaymentHistory {
  constructor(private repo: PaymentHistoryRepository) {}
  async list(actor: Actor) {
    if (actor.role !== 'support' || !actor.region)
      throw new Failure('forbidden', 'Требуется роль поддержки с назначенным регионом');
    return this.repo.list(actor.region);
  }
}

export interface PaymentGateway<T extends PaymentChoice> {
  charge(orderId: string, amount: number, currency: Currency, choice: T): Promise<string | null>;
  refund(reference: string, amount: number, currency: Currency, reason: string): Promise<string | null>;
}
export type Gateways = {
  [M in PaymentChoice['method']]: PaymentGateway<Extract<PaymentChoice, { method: M }>>;
};
export type SuccessfulPayment = {
  refundedAmount: number;
  id: string; method: PaymentChoice['method']; amount: number; currency: Currency; reference: string;
};
export interface PaymentRepository {
  findAll(orderId: string): Promise<SuccessfulPayment[]>;
  recordRefund(paymentId: string, reference: string, currency: Currency, reason: string, amount: number): Promise<void>;
  record(orderId: string, amount: number, currency: Currency, method: PaymentChoice['method'], reference: string): Promise<void>;
}
export class PaymentService implements Payments {
  constructor(private repo: PaymentRepository, private gateways: Gateways) {}
  async pay(id: string, amount: number, currency: Currency, choice: PaymentChoice) {
    positive(amount, Number.MAX_SAFE_INTEGER);
    const reference = choice.method === 'card'
      ? await this.gateways.card.charge(id, amount, currency, choice)
      : await this.gateways.paypal.charge(id, amount, currency, choice);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(id, amount, currency, choice.method, reference);
  }
  async refund(orderId: string, reason: string, amount: number) {
    let remaining = positive(amount, Number.MAX_SAFE_INTEGER);
    const payments = await this.repo.findAll(orderId);
    const parts: { payment: SuccessfulPayment; value: number }[] = [];
    for (const payment of payments) {
      const value = Math.min(remaining, payment.amount - payment.refundedAmount);
      if (value <= 0) continue;
      parts.push({ payment, value });
      remaining -= value;
      if (!remaining) break;
    }
    if (remaining) throw new Failure('conflict', 'Недостаточно средств для возврата');
    for (const { payment, value } of parts) {
      const gateway = this.gateways[payment.method];
      const reference = await gateway.refund(payment.reference, value, payment.currency, reason);
      if (!reference) throw new Failure('conflict', 'Провайдер отклонил возврат');
      await this.repo.recordRefund(payment.id, reference, payment.currency, reason, value);
    }
  }
}
