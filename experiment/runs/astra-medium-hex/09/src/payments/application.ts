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
  captured(orderId: string): Promise<(CapturedPayment & { requestKey: string | null })[]>;
  recordRefund(orderId: string, payment: CapturedPayment, refundReference: string, reason: string): Promise<void>;
  record(orderId: string, amount: Money, reference: string, method: PaymentChoice['method'], requestKey?: string): Promise<void>;
}
export class Payments implements OrderPayments {
  constructor(private gateways: Record<PaymentChoice['method'], PaymentGateway>, private repo: PaymentRepository) {}
  async refund(orderId: string, reason: string) {
    const captures = await this.repo.captured(orderId);
    if (!captures.length) return null;
    let minorUnits = 0;
    for (const payment of captures) {
      const reference = await this.gateways[payment.method].refund(payment.reference, payment.amount, reason);
      await this.repo.recordRefund(orderId, payment, reference, reason);
      minorUnits += payment.amount.minorUnits;
    }
    return { minorUnits, currency: captures[0].amount.currency };
  }
  async pay(orderId: string, total: Money, choice: PaymentChoice, installment?: number, requestKey?: string) {
    const captures = await this.repo.captured(orderId);
    const paid = captures.reduce((sum, p) => sum + p.amount.minorUnits, 0);
    const previous = requestKey && captures.find(p => p.requestKey === requestKey);
    if (previous) {
      if (previous.method !== choice.method || (installment !== undefined && previous.amount.minorUnits !== installment))
        throw new Failure('conflict', 'Ключ платежа уже использован для другого запроса');
      return paid;
    }
    const remaining = total.minorUnits - paid;
    const minorUnits = installment ?? remaining;
    if (minorUnits > remaining) throw new Failure('conflict', 'Сумма платежа превышает остаток заказа');
    if (!remaining) return paid;
    const amount = { minorUnits, currency: total.currency };
    const authorization = choice.method === 'card' ? choice.cardToken : choice.approvalId;
    const reference = await this.gateways[choice.method].charge(orderId, amount, authorization);
    if (!reference) throw new Failure('declined', 'Платёж отклонён');
    await this.repo.record(orderId, amount, reference, choice.method, requestKey);
    return paid + minorUnits;
  }
}
