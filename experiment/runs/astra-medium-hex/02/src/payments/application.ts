import { OrderPayments, PaymentChoice } from './contracts';
import { Failure } from '../shared/errors';
export interface PaymentGateway {
  refund(paymentReference: string, amountKopecks: number): Promise<string>;
  charge(orderId: string, amountKopecks: number, authorization: string): Promise<string | null>;
}
export interface CapturedPayment {
  reference: string;
  method: PaymentChoice['method'];
  amountKopecks: number;
}
export interface PaymentRepository {
  captured(orderId: string): Promise<CapturedPayment | null>;
  recordRefund(orderId: string, amountKopecks: number, refundReference: string): Promise<void>;
  record(orderId: string, amountKopecks: number, reference: string, method: PaymentChoice['method']): Promise<void>;
}
export class Payments implements OrderPayments {
  constructor(private gateways: Record<PaymentChoice['method'], PaymentGateway>, private repo: PaymentRepository) {}
  async refund(orderId: string) {
    const payment = await this.repo.captured(orderId);
    if (!payment) throw new Failure('conflict', 'Исходный платёж не найден');
    const reference = await this.gateways[payment.method].refund(payment.reference, payment.amountKopecks);
    await this.repo.recordRefund(orderId, payment.amountKopecks, reference);
    return payment.amountKopecks;
  }
  async pay(orderId: string, amountKopecks: number, choice: PaymentChoice) {
    const authorization = choice.method === 'card' ? choice.cardToken : choice.approvalId;
    const reference = await this.gateways[choice.method].charge(orderId, amountKopecks, authorization);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(orderId, amountKopecks, reference, choice.method);
  }
}
