import { TEST_ADDRESS } from '../fakes';
import { describe, expect, it } from 'vitest';
import { OrderOverpaymentError } from '../../src/orders/domain/errors';
import { Order } from '../../src/orders/domain/Order';
import { PaymentExceedsBalanceError } from '../../src/payments/domain/errors';
import { remainingToPay, resolvePaymentAmount, type PayableOrder } from '../../src/payments/domain/Payment';
import { ConflictError, ValidationError } from '../../src/shared/domain/errors';

const now = new Date('2026-06-01T12:00:00Z');

const place = () =>
  Order.place({
    id: 'o1',
    customerId: 'u1',
    lines: [{ productId: 'p1', productName: 'A', unitPriceKopecks: 15_000, currency: 'RUB', quantity: 2 }],
    deliveryAddress: TEST_ADDRESS, now,
  });

describe('Order: payment in parts', () => {
  it('becomes paid only when successful payments cover the total', () => {
    const order = place();
    expect(order.totalKopecks).toBe(30_000);
    order.recordPayment('pay1', 10_000, now);
    expect(order).toMatchObject({ status: 'pending_payment', paidKopecks: 10_000, remainingKopecks: 20_000, paidAt: null });
    order.recordPayment('pay2', 20_000, now);
    expect(order).toMatchObject({ status: 'paid', paidKopecks: 30_000, remainingKopecks: 0 });
    expect(order.paidAt).toEqual(now);
    expect(order.payments.map((p) => p.paymentId)).toEqual(['pay1', 'pay2']);
  });

  it('forbids overpayment, duplicate and invalid payments', () => {
    const order = place();
    order.recordPayment('pay1', 25_000, now);
    expect(() => order.recordPayment('pay2', 5_001, now)).toThrow(OrderOverpaymentError);
    expect(() => order.recordPayment('pay1', 1_000, now)).toThrow(expect.objectContaining({ code: 'payment_already_recorded' }));
    expect(() => order.recordPayment('pay3', 0, now)).toThrow(ValidationError);
    expect(order.paidKopecks).toBe(25_000);
    order.recordPayment('pay4', 5_000, now);
    expect(() => order.recordPayment('pay5', 1, now)).toThrow(ConflictError);
  });

  it('requires a full refund of every successful payment to cancel', () => {
    const order = place();
    order.recordPayment('pay1', 10_000, now);
    order.recordPayment('pay2', 5_000, now);
    expect(order.requiresRefundOnCancel).toBe(true);

    const refund = (paymentId: string, amountKopecks: number) => ({ refundId: `r-${paymentId}`, paymentId, amountKopecks, currency: 'RUB' as const });
    expect(() => order.cancel({ now, reason: 'Передумал' })).toThrow(expect.objectContaining({ code: 'refund_required' }));
    expect(() => order.cancel({ now, reason: 'Передумал', refunds: [refund('pay1', 10_000)] })).toThrow(
      expect.objectContaining({ code: 'refund_required' }),
    );
    expect(() => order.cancel({ now, reason: 'Передумал', refunds: [refund('pay1', 10_000), refund('pay2', 4_999)] })).toThrow(
      expect.objectContaining({ code: 'refund_mismatch' }),
    );
    expect(() =>
      order.cancel({ now, reason: 'Передумал', refunds: [refund('pay1', 10_000), refund('pay2', 5_000), refund('other', 1)] }),
    ).toThrow(expect.objectContaining({ code: 'refund_mismatch' }));
    expect(order.status).toBe('pending_payment');

    order.cancel({ now, reason: 'Передумал', refunds: [refund('pay2', 5_000), refund('pay1', 10_000)] });
    expect(order.status).toBe('cancelled');
    expect(order.refunds.map((r) => r.paymentId).sort()).toEqual(['pay1', 'pay2']);
  });
});

describe('payments: amount of a part', () => {
  const payable = (paidKopecks: number): PayableOrder => ({
    orderId: 'o1',
    amountKopecks: 30_000,
    paidKopecks,
    region: null,
    currency: 'RUB',
    status: 'pending_payment',
  });

  it('defaults to the remaining balance and refuses to exceed it', () => {
    expect(remainingToPay(payable(12_000))).toBe(18_000);
    expect(resolvePaymentAmount(payable(12_000))).toBe(18_000);
    expect(resolvePaymentAmount(payable(12_000), 5_000)).toBe(5_000);
    expect(() => resolvePaymentAmount(payable(12_000), 18_001)).toThrow(PaymentExceedsBalanceError);
    expect(() => resolvePaymentAmount(payable(0), 0)).toThrow(ValidationError);
    expect(() => resolvePaymentAmount(payable(0), 1.5)).toThrow(ValidationError);
    expect(() => resolvePaymentAmount({ ...payable(30_000), status: 'paid' })).toThrow(ConflictError);
  });
});
