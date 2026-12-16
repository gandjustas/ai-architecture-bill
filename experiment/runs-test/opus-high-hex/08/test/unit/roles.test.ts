import { describe, expect, it } from 'vitest';
import { OrderAccessPolicy } from '../../src/orders/domain/accessPolicy';
import { Order } from '../../src/orders/domain/Order';
import { RefundPayment } from '../../src/payments/application/RefundPayment';
import type { RefundGateway } from '../../src/payments/application/ports';
import { PaymentAccessPolicy } from '../../src/payments/domain/accessPolicy';
import { Card } from '../../src/payments/domain/Card';
import { Payment } from '../../src/payments/domain/Payment';
import type { PaymentRepository } from '../../src/payments/domain/PaymentRepository';
import type { Refund } from '../../src/payments/domain/Refund';
import type { RefundRepository } from '../../src/payments/domain/RefundRepository';
import type { Actor, Role } from '../../src/shared/domain/Actor';
import { ForbiddenError, ValidationError } from '../../src/shared/domain/errors';
import { parseRole, User } from '../../src/users/domain/User';
import { FakeTx, fixedClock, uuidIds } from '../fakes';

const now = new Date('2026-06-01T12:00:00Z');
const as = (role: Role, userId = `${role}-1`): Actor => ({ userId, role });
const owner = as('customer', 'owner');

describe('role policies', () => {
  it('orders: manager and admin see all orders, only admin cancels others\' orders', () => {
    expect((['customer', 'manager', 'support', 'admin'] as Role[]).map((r) => OrderAccessPolicy.canViewAllOrders(as(r)))).toEqual([
      false,
      true,
      false,
      true,
    ]);

    const order = Order.place({
      id: 'o1',
      customerId: owner.userId,
      lines: [{ productId: 'p1', productName: 'A', unitPriceKopecks: 100, currency: 'RUB', quantity: 1 }],
      now,
    });
    expect(order.isVisibleTo(owner)).toBe(true);
    expect(order.isVisibleTo(as('customer'))).toBe(false);
    expect(order.isVisibleTo(as('support'))).toBe(false);
    expect(order.isVisibleTo(as('manager'))).toBe(true);
    expect(order.canBeCancelledBy(owner)).toBe(true);
    expect(order.canBeCancelledBy(as('manager'))).toBe(false);
    expect(order.canBeCancelledBy(as('support'))).toBe(false);
    expect(order.canBeCancelledBy(as('admin'))).toBe(true);
  });

  it('payments: support and admin see all payments, support cannot refund', () => {
    expect(PaymentAccessPolicy.canViewAllPayments(as('support'))).toBe(true);
    expect(PaymentAccessPolicy.canViewAllPayments(as('manager'))).toBe(false);
    const payment = paidPayment();
    expect(payment.isVisibleTo(owner)).toBe(true);
    expect(payment.isVisibleTo(as('support'))).toBe(true);
    expect(payment.isVisibleTo(as('manager'))).toBe(false);
    expect(payment.canBeRefundedBy(owner)).toBe(true);
    expect(payment.canBeRefundedBy(as('admin'))).toBe(true);
    expect(payment.canBeRefundedBy(as('support'))).toBe(false);
    expect(payment.canBeRefundedBy(as('manager'))).toBe(false);
  });

  it('users: only known roles can be assigned', () => {
    expect(parseRole('support')).toBe('support');
    expect(() => parseRole('root')).toThrow(ValidationError);
    const user = User.register({ id: 'u', email: 'a@b.cd', name: 'A', passwordHash: 'h', role: 'customer', now });
    user.changeRole('manager');
    expect(user.role).toBe('manager');
  });
});

describe('RefundPayment', () => {
  it('refuses a refund requested by support and leaves the payment untouched', async () => {
    const payment = paidPayment();
    const gatewayCalls: unknown[] = [];
    const gateway: RefundGateway = {
      refund: async (request) => {
        gatewayCalls.push(request);
        return { approved: true, refundId: 'r1' };
      },
    };
    const refunds: Refund[] = [];
    const refundRepo: RefundRepository = { add: async (r) => void refunds.push(r), listByPayment: async () => refunds };
    const paymentRepo: PaymentRepository = {
      findById: async () => payment,
      findByIdForUpdate: async () => payment,
      listByOrder: async () => [payment],
      list: async () => [payment],
      save: async () => undefined,
    };
    const useCase = new RefundPayment(paymentRepo, refundRepo, { card: gateway, paypal: gateway }, new FakeTx(), uuidIds, fixedClock);
    const command = { orderId: 'o1', paymentId: 'pay1', amountKopecks: 50_000, currency: 'RUB' as const, reason: 'test' };

    await expect(useCase.refundPayment({ ...command, requestedBy: as('support') })).rejects.toBeInstanceOf(ForbiddenError);
    expect(gatewayCalls).toEqual([]);
    expect(payment.status).toBe('succeeded');

    const refund = await useCase.refundPayment({ ...command, requestedBy: as('admin') });
    expect(refund.amountKopecks).toBe(50_000);
    expect(payment.status).toBe('refunded');
  });
});

function paidPayment(): Payment {
  return Payment.byCard({
    id: 'pay1',
    order: { orderId: 'o1', amountKopecks: 50_000, paidKopecks: 0, currency: 'RUB', status: 'pending_payment' },
    amountKopecks: 50_000,
    payerId: owner.userId,
    card: Card.create({ number: '4242 4242 4242 4242', expMonth: 12, expYear: 2030, cvc: '123' }, now),
    result: { approved: true, transactionId: 'tx1' },
    now,
  });
}
