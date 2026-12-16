import { CardPayments } from './contracts';
import { Failure } from '../shared/errors';
export interface CardGateway {
  charge(orderId: string, amountKopecks: number, cardToken: string): Promise<string | null>;
}
export interface PaymentRepository {
  record(orderId: string, amountKopecks: number, reference: string): Promise<void>;
}
export class Payments implements CardPayments {
  constructor(private gateway: CardGateway, private repo: PaymentRepository) {}
  async pay(orderId: string, amountKopecks: number, token: string) {
    const reference = await this.gateway.charge(orderId, amountKopecks, token);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(orderId, amountKopecks, reference);
  }
}
