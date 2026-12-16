import { Money } from '../shared/money';
import { OrderPayments, PaymentChoice } from './contracts';
import { Failure } from '../shared/errors';
export interface PaymentGateway {
  refund(paymentReference: string, amount: Money, reason: string): Promise<string>;
  charge(orderId: string, amount: Money, authorization: string): Promise<string | null>;
}
export interface CapturedPayment {
  reference: string;
  method: PaymentChoice['method'];
  amount: Money;
}
export interface PaymentRepository {
  captured(orderId: string): Promise<CapturedPayment | null>;
  recordRefund(orderId: string, amount: Money, refundReference: string, reason: string): Promise<void>;
  record(orderId: string, amount: Money, reference: string, method: PaymentChoice['method']): Promise<void>;
}
export class Payments implements OrderPayments {
  constructor(private gateways: Record<PaymentChoice['method'], PaymentGateway>, private repo: PaymentRepository) {}
  async refund(orderId: string, reason: string) {
    const payment = await this.repo.captured(orderId);
    if (!payment) throw new Failure('conflict', 'Исходный платёж не найден');
    const reference = await this.gateways[payment.method].refund(payment.reference, payment.amount, reason);
    await this.repo.recordRefund(orderId, payment.amount, reference, reason);
    return payment.amount;
  }
  async pay(orderId: string, amount: Money, choice: PaymentChoice) {
    const authorization = choice.method === 'card' ? choice.cardToken : choice.approvalId;
    const reference = await this.gateways[choice.method].charge(orderId, amount, authorization);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(orderId, amount, reference, choice.method);
  }
}
