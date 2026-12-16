import { Failure, positive } from '../shared';
import type { PaymentChoice, Payments } from './api';

export interface PaymentGateway<T extends PaymentChoice> {
  charge(orderId: string, amount: number, choice: T): Promise<string | null>;
}
export type Gateways = {
  [M in PaymentChoice['method']]: PaymentGateway<Extract<PaymentChoice, { method: M }>>;
};
export interface PaymentRepository {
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
}
