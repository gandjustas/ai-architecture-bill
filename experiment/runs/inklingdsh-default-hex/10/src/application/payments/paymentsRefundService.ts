import { randomUUID } from 'crypto';
import { createRefund, markRefundFailed, markRefundSucceeded, ReturnedPosition } from '../../domain/payments/refund';
import { RefundRepository } from '../../domain/payments/refundRepository';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { Payment } from '../../domain/payments/payment';
import { PaymentGateway } from '../../domain/payments/paymentGateway';
import { PayPalGateway } from '../../domain/payments/paypalGateway';
import { PaymentDeclinedError, ValidationError, ConflictError } from '../../domain/shared/errors';
import { RefundBalance, RefundOrderRequest, RefundPartRequest, RefundResult, RefundService } from '../orders/ports/refundService';

/**
 * Splits `total` across `weights` via the largest-remainder method.
 * The sum of the result is exactly `total`.
 */
function splitAmount(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new ValidationError('Cannot split a refund across payments with no amounts');
  if (total <= 0) throw new ValidationError('Refund amount must be a positive integer');
  const raw = weights.map((w) => (total * w) / sum);
  const floors = raw.map((v) => Math.floor(v));
  let remainder = total - floors.reduce((a, b) => a + b, 0);
  const byFraction = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  const result = [...floors];
  for (const { i } of byFraction) {
    if (remainder <= 0) break;
    result[i] = (result[i] ?? 0) + 1;
    remainder -= 1;
  }
  return result;
}

interface RefundContext {
  readonly refunds: RefundRepository;
  readonly cardGateway: PaymentGateway;
  readonly paypalGateway: PayPalGateway;
  readonly groupId: string;
}

async function refundPayment(
  payment: Payment,
  amountKopecks: number,
  reason: string,
  returnedItems: readonly ReturnedPosition[],
  ctx: RefundContext,
): Promise<RefundResult> {
  const refund = createRefund({
    id: randomUUID(),
    orderId: payment.orderId,
    groupId: ctx.groupId,
    paymentId: payment.id,
    method: payment.method,
    amountKopecks,
    currency: payment.currency,
    reason,
    returnedItems,
  });
  await ctx.refunds.save(refund);

  const result = payment.method === 'card'
    ? await ctx.cardGateway.refund({
        paymentId: payment.id,
        amountKopecks,
        currency: payment.currency,
        transactionId: payment.transactionId,
      })
    : await ctx.paypalGateway.refund({
        transactionId: payment.transactionId ?? '',
        amountKopecks,
        currency: payment.currency,
      });

  if (result.status !== 'succeeded') {
    const failed = markRefundFailed(refund);
    await ctx.refunds.save(failed);
    throw new PaymentDeclinedError('Refund was declined by the gateway');
  }

  const succeededRefund = markRefundSucceeded(refund, result.transactionId ?? `refund-${refund.id}`);
  const saved = await ctx.refunds.save(succeededRefund);
  return {
    refundId: saved.id,
    groupId: saved.groupId,
    method: saved.method,
    status: 'succeeded',
    currency: saved.currency,
    amountKopecks: saved.amountKopecks,
    reason: saved.reason,
    returnedItems: saved.returnedItems,
  };
}

/**
 * Payments-context implementation of the orders context's RefundService port.
 * Refunds successful payments through the same provider they were made with
 * (card or PayPal).
 */
export class PaymentsRefundService implements RefundService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway,
  ) {}

  async refundOrder(command: RefundOrderRequest): Promise<RefundResult[]> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Refund reason is required');
    }

    const payments = await this.payments.findByOrderId(command.orderId);
    const succeeded = payments.filter((p) => p.status === 'succeeded');
    if (succeeded.length === 0) return []; // nothing to refund

    const ctx: RefundContext = {
      refunds: this.refunds,
      cardGateway: this.cardGateway,
      paypalGateway: this.paypalGateway,
      groupId: randomUUID(),
    };

    const results: RefundResult[] = [];
    for (const payment of succeeded) {
      const result = await refundPayment(payment, payment.amountKopecks, command.reason, command.returnedItems, ctx);
      results.push(result);
    }
    return results;
  }

  async refundPart(command: RefundPartRequest): Promise<RefundResult[]> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Refund reason is required');
    }
    if (!Number.isInteger(command.amountKopecks) || command.amountKopecks <= 0) {
      throw new ValidationError('Refund amount must be a positive integer (kopecks)');
    }
    if (!command.returnedItems || command.returnedItems.length === 0) {
      throw new ValidationError('At least one returned position is required');
    }

    const payments = await this.payments.findByOrderId(command.orderId);
    const succeeded = payments.filter((p) => p.status === 'succeeded');
    if (succeeded.length === 0) {
      throw new ConflictError('Order has no successful payments to refund');
    }

    const paid = succeeded.reduce((sum, p) => sum + p.amountKopecks, 0);
    if (command.amountKopecks > paid) {
      throw new ConflictError(`Refund amount (${command.amountKopecks}) exceeds the amount paid (${paid})`);
    }

    // Distribute the amount across the successful payments, pro-rata by payment amount.
    const splits = splitAmount(command.amountKopecks, succeeded.map((p) => p.amountKopecks));

    const ctx: RefundContext = {
      refunds: this.refunds,
      cardGateway: this.cardGateway,
      paypalGateway: this.paypalGateway,
      groupId: randomUUID(),
    };

    const results: RefundResult[] = [];
    for (let i = 0; i < succeeded.length; i++) {
      const amount = splits[i] ?? 0;
      if (amount <= 0) continue; // skip payments that get no refund share
      const payment = succeeded[i]!;
      const result = await refundPayment(payment, amount, command.reason, command.returnedItems, ctx);
      results.push(result);
    }
    return results;
  }

  async refundBalance(orderId: string): Promise<RefundBalance> {
    if (!orderId) throw new ValidationError('orderId is required');

    const payments = await this.payments.findByOrderId(orderId);
    const paidKopecks = payments
      .filter((p) => p.status === 'succeeded')
      .reduce((sum, p) => sum + p.amountKopecks, 0);

    const refunds = await this.refunds.findByOrderId(orderId);
    const succeededRefunds = refunds.filter((r) => r.status === 'succeeded');
    const refundedKopecks = succeededRefunds.reduce((sum, r) => sum + r.amountKopecks, 0);

    // Count each refund operation once (records in the same group share returnedItems).
    const returnedQuantityByItem: Record<string, number> = {};
    const seenGroups = new Set<string>();
    for (const r of succeededRefunds) {
      if (seenGroups.has(r.groupId)) continue;
      seenGroups.add(r.groupId);
      for (const item of r.returnedItems) {
        returnedQuantityByItem[item.orderItemId] = (returnedQuantityByItem[item.orderItemId] ?? 0) + item.quantity;
      }
    }

    return { paidKopecks, refundedKopecks, returnedQuantityByItem };
  }
}
