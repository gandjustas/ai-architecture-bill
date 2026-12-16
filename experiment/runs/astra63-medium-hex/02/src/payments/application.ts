import { Failure, positive } from '../shared';
import type { PaymentChoice, Payments } from './api';

export interface PaymentGateway<T extends PaymentChoice> {
  charge(orderId: string, amount: number, choice: T): Promise<string | null>;
  refund(reference: string, amount: number): Promise<string | null>;
}
export type Gateways = {
  [M in PaymentChoice['method']]: PaymentGateway<Extract<PaymentChoice, { method: M }>>;
};
export interface PaymentRepository {
  find(orderId: string): Promise<{
    method: PaymentChoice['method']; amount: number; reference: string
  } | undefined>;
  recordRefund(orderId: string, reference: string): Promise<void>;
  record(orderId: string, amount: number, method: PaymentChoice['method'], reference: string): Promise<void>;
}
export class PaymentService implements Payments {
  constructor(private repo: PaymentRepository, private gateways: Gateways) {}
  async pay(id: string, amount: number, choice: PaymentChoice) {
    positive(amount, Number.MAX_SAFE_INTEGER);
    const reference = choice.method === 'card'
      ? await this.gateways.card.charge(id, amount, choice)
      : await this.gateways.paypal.charge(id, amount, choice);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(id, amount, choice.method, reference);
  }
  async refund(orderId: string) {
    const payment = await this.repo.find(orderId);
    if (!payment) throw new Failure('conflict', 'Исходный платёж не найден');
    const gateway = this.gateways[payment.method];
    const reference = await gateway.refund(payment.reference, payment.amount);
    if (!reference) throw new Failure('conflict', 'Провайдер отклонил возврат');
    await this.repo.recordRefund(orderId, reference);
  }
}
