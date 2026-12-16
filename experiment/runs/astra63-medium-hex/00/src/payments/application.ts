import { Failure, positive } from '../shared';
import type { Payments } from './api';

export interface CardGateway {
  charge(orderId: string, amount: number, token: string): Promise<string | null>;
}
export interface PaymentRepository {
  record(orderId: string, amount: number, reference: string): Promise<void>;
}
export class CardPayments implements Payments {
  constructor(private repo: PaymentRepository, private gateway: CardGateway) {}
  async pay(id: string, amount: number, token: string) {
    positive(amount, Number.MAX_SAFE_INTEGER);
    const reference = await this.gateway.charge(id, amount, token);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(id, amount, reference);
  }
}
