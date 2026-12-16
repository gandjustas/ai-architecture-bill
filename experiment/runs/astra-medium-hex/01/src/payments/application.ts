import { OrderPayments, PaymentChoice } from './contracts';
import { Failure } from '../shared/errors';
export interface PaymentGateway {
  charge(orderId: string, amountKopecks: number, authorization: string): Promise<string | null>;
}
export interface PaymentRepository {
  record(orderId: string, amountKopecks: number, reference: string, method: PaymentChoice['method']): Promise<void>;
}
export class Payments implements OrderPayments {
  constructor(private gateways: Record<PaymentChoice['method'], PaymentGateway>, private repo: PaymentRepository) {}
  async pay(orderId: string, amountKopecks: number, choice: PaymentChoice) {
    const authorization = choice.method === 'card' ? choice.cardToken : choice.approvalId;
    const reference = await this.gateways[choice.method].charge(orderId, amountKopecks, authorization);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(orderId, amountKopecks, reference, choice.method);
  }
}
