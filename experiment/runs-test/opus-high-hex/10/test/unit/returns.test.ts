import { describe, expect, it } from 'vitest';
import { Order, type RefundReceipt } from '../../src/orders/domain/Order';
import { allocateRefund, discountedValue } from '../../src/orders/domain/returns';
import { ConflictError, ValidationError } from '../../src/shared/domain/errors';
import { TEST_ADDRESS } from '../fakes';

const now = new Date('2026-06-01T12:00:00Z');

/** 3 × 333,33 ₽ + 1 × 1,01 ₽ с промокодом SALE20 — суммы с неудобным округлением. */
function paidOrder(payments: number[] = []): Order {
  const order = Order.place({
    id: 'o1',
    customerId: 'u1',
    lines: [
      { productId: 'a', productName: 'A', unitPriceKopecks: 33_333, currency: 'RUB', quantity: 3 },
      { productId: 'b', productName: 'B', unitPriceKopecks: 101, currency: 'RUB', quantity: 1 },
    ],
    promoCode: 'SALE20',
    deliveryAddress: TEST_ADDRESS,
    now,
  });
  const parts = payments.length > 0 ? payments : [order.totalKopecks];
  parts.forEach((amount, i) => order.recordPayment(`pay${i + 1}`, amount, now));
  return order;
}

const receipts = (allocations: readonly { paymentId: string; amountKopecks: number }[], n: number): RefundReceipt[] =>
  allocations.map((a) => ({ refundId: `r${n}-${a.paymentId}`, paymentId: a.paymentId, amountKopecks: a.amountKopecks, currency: 'RUB' }));

describe('return amount', () => {
  it('applies the order discount proportionally', () => {
    expect(discountedValue(100_000, 400_000, 80_000)).toBe(80_000);
    expect(discountedValue(400_000, 400_000, 80_000)).toBe(320_000);
    expect(discountedValue(5_000, 5_000, 0)).toBe(5_000);
    // Не теряет точность на больших суммах.
    expect(discountedValue(9_000_000_000_000, 10_000_000_000_000, 5_000_000_000_000)).toBe(4_500_000_000_000);
  });

  it('adds up to exactly the paid total when everything is returned piece by piece', () => {
    const order = paidOrder();
    expect(order.totalKopecks).toBe(80_080); // 100 100 − 20 020
    const amounts: number[] = [];
    for (const items of [[{ productId: 'a', quantity: 1 }], [{ productId: 'b', quantity: 1 }], [{ productId: 'a', quantity: 2 }]]) {
      const plan = order.planReturn(items);
      amounts.push(plan.amountKopecks);
      order.recordReturn({ returnId: `ret${amounts.length}`, items, reason: 'Брак', refunds: receipts(plan.allocations, amounts.length), now });
    }
    expect(amounts.every((a) => a > 0)).toBe(true);
    expect(amounts.reduce((s, a) => s + a, 0)).toBe(order.totalKopecks);
    expect(order.refundedKopecks).toBe(order.paidKopecks);
    expect(order.status).toBe('paid');
    expect(() => order.planReturn([{ productId: 'a', quantity: 1 }])).toThrow(expect.objectContaining({ code: 'return_quantity_exceeded' }));
  });
});

describe('refund allocation', () => {
  it('takes the refund from payments in payment order, never more than is left on each', () => {
    const balances = [
      { paymentId: 'p1', refundableKopecks: 10_000 },
      { paymentId: 'p2', refundableKopecks: 0 },
      { paymentId: 'p3', refundableKopecks: 50_000 },
    ];
    expect(allocateRefund(5_000, balances)).toEqual([{ paymentId: 'p1', amountKopecks: 5_000 }]);
    expect(allocateRefund(25_000, balances)).toEqual([
      { paymentId: 'p1', amountKopecks: 10_000 },
      { paymentId: 'p3', amountKopecks: 15_000 },
    ]);
    expect(allocateRefund(0, balances)).toEqual([]);
    expect(() => allocateRefund(60_001, balances)).toThrow();
  });

  it('spreads returns over several payments of the order', () => {
    const order = paidOrder([30_000, 50_080]);
    const first = order.planReturn([{ productId: 'a', quantity: 2 }]);
    expect(first.amountKopecks).toBe(53_333);
    expect(first.allocations).toEqual([
      { paymentId: 'pay1', amountKopecks: 30_000 },
      { paymentId: 'pay2', amountKopecks: 23_333 },
    ]);
    order.recordReturn({ returnId: 'ret1', items: first.items, reason: 'Брак', refunds: receipts(first.allocations, 1), now });
    expect(order.refundableBalances).toEqual([
      { paymentId: 'pay1', refundableKopecks: 0 },
      { paymentId: 'pay2', refundableKopecks: 26_747 },
    ]);
  });
});

describe('Order: item returns', () => {
  it('is possible only for paid or delivered orders and only for items of the order', () => {
    const unpaid = Order.place({
      id: 'o2',
      customerId: 'u1',
      lines: [{ productId: 'a', productName: 'A', unitPriceKopecks: 33_333, currency: 'RUB', quantity: 1 }],
      deliveryAddress: TEST_ADDRESS,
      now,
    });
    expect(() => unpaid.planReturn([{ productId: 'a', quantity: 1 }])).toThrow(expect.objectContaining({ code: 'order_not_returnable' }));

    const order = paidOrder();
    expect(() => order.planReturn([])).toThrow(ValidationError);
    expect(() => order.planReturn([{ productId: 'zzz', quantity: 1 }])).toThrow(expect.objectContaining({ code: 'return_item_not_in_order' }));
    expect(() => order.planReturn([{ productId: 'a', quantity: 0 }])).toThrow(ValidationError);
    expect(() => order.planReturn([{ productId: 'a', quantity: 1 }, { productId: 'a', quantity: 1 }])).toThrow(ValidationError);
    expect(() => order.planReturn([{ productId: 'a', quantity: 4 }])).toThrow(ConflictError);
    order.markDelivered(now);
    expect(order.planReturn([{ productId: 'b', quantity: 1 }]).amountKopecks).toBe(81);
  });

  it('refuses refunds that do not match the planned allocation', () => {
    const order = paidOrder();
    const items = [{ productId: 'a', quantity: 1 }];
    const plan = order.planReturn(items);
    const [refund] = receipts(plan.allocations, 1);
    expect(() => order.recordReturn({ returnId: 'x', items, reason: 'Брак', refunds: [], now })).toThrow(
      expect.objectContaining({ code: 'refund_required' }),
    );
    expect(() =>
      order.recordReturn({ returnId: 'x', items, reason: 'Брак', refunds: [{ ...refund!, amountKopecks: refund!.amountKopecks + 1 }], now }),
    ).toThrow(expect.objectContaining({ code: 'refund_mismatch' }));
    expect(() => order.recordReturn({ returnId: 'x', items, reason: '  ', refunds: [refund!], now })).toThrow(ValidationError);
    expect(order.returns).toEqual([]);
  });

  it('on cancellation refunds only what has not been returned yet', () => {
    const order = paidOrder([30_000, 50_080]);
    const items = [{ productId: 'a', quantity: 2 }];
    const plan = order.planReturn(items);
    order.recordReturn({ returnId: 'ret1', items, reason: 'Брак', refunds: receipts(plan.allocations, 1), now });
    expect(order.keptLines).toEqual([
      { productId: 'a', quantity: 1 },
      { productId: 'b', quantity: 1 },
    ]);
    // pay1 уже возвращён полностью — при отмене возвращается только остаток pay2.
    expect(() =>
      order.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'c', paymentId: 'pay2', amountKopecks: 50_080, currency: 'RUB' }] }),
    ).toThrow(expect.objectContaining({ code: 'refund_mismatch' }));
    order.cancel({ now, reason: 'Передумал', refunds: [{ refundId: 'c', paymentId: 'pay2', amountKopecks: 26_747, currency: 'RUB' }] });
    expect(order.status).toBe('cancelled');
    expect(order.refundedKopecks).toBe(order.paidKopecks);
  });
});
