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
  captured(orderId: string): Promise<(CapturedPayment & { requestKey: string | null; refundedMinorUnits: number })[]>;
  recordRefund(orderId: string, payment: CapturedPayment, minorUnits: number, refundReference: string, reason: string, returnId?: string): Promise<void>;
  record(orderId: string, amount: Money, reference: string, method: PaymentChoice['method'], requestKey?: string): Promise<void>;
}
export class Payments implements OrderPayments {
  constructor(private gateways: Record<PaymentChoice['method'], PaymentGateway>, private repo: PaymentRepository) {}
  async refund(orderId: string, reason: string, itemReturn?: { id: string; minorUnits: number }) {
    const captures = await this.repo.captured(orderId);
    const available = captures.reduce((sum, p) => sum + (p.amount.minorUnits - p.refundedMinorUnits), 0);
    const minorUnits = itemReturn?.minorUnits ?? available;
    if (minorUnits > available) throw new Failure('conflict', 'Сумма возврата превышает остаток оплаченных средств');
    if (!minorUnits) return null;
    let remaining = minorUnits;
    for (const payment of captures) {
      const part = Math.min(remaining, payment.amount.minorUnits - payment.refundedMinorUnits);
      if (!part) continue;
      const amount = { minorUnits: part, currency: payment.amount.currency };
      const reference = await this.gateways[payment.method].refund(payment.reference, amount, reason);
      await this.repo.recordRefund(orderId, payment, part, reference, reason, itemReturn?.id);
      remaining -= part;
      if (!remaining) break;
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
