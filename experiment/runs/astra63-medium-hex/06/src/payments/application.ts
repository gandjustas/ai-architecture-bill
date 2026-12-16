import { Failure, positive, type Currency } from '../shared';
import type { PaymentChoice, Payments, PaymentHistory, PaymentSummary } from './api';
import type { Actor } from '../users/api';

export interface PaymentHistoryRepository {
  list(): Promise<PaymentSummary[]>;
}

export class ViewPayments implements PaymentHistory {
  constructor(private repo: PaymentHistoryRepository) {}
  async list(actor: Actor) {
    if (actor.role !== 'support') throw new Failure('forbidden', 'Требуется роль поддержки');
    return this.repo.list();
  }
}

export interface PaymentGateway<T extends PaymentChoice> {
  charge(orderId: string, amount: number, currency: Currency, choice: T): Promise<string | null>;
  refund(reference: string, amount: number, currency: Currency, reason: string): Promise<string | null>;
}
export type Gateways = {
  [M in PaymentChoice['method']]: PaymentGateway<Extract<PaymentChoice, { method: M }>>;
};
export interface PaymentRepository {
  find(orderId: string): Promise<{
    method: PaymentChoice['method']; amount: number; currency: Currency; reference: string
  } | undefined>;
  recordRefund(orderId: string, reference: string, currency: Currency, reason: string): Promise<void>;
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
  async refund(orderId: string, reason: string) {
    const payment = await this.repo.find(orderId);
    if (!payment) throw new Failure('conflict', 'Исходный платёж не найден');
    const gateway = this.gateways[payment.method];
    const reference = await gateway.refund(payment.reference, payment.amount, payment.currency, reason);
    if (!reference) throw new Failure('conflict', 'Провайдер отклонил возврат');
    await this.repo.recordRefund(orderId, reference, payment.currency, reason);
  }
}
