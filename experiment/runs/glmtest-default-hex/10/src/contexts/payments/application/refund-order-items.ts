import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { formatAmount } from '../domain/payment';
import {
  Refund,
  RefundItem,
  computeRefundAmount,
  distributeRefund,
  validateRefundItems,
} from '../domain/refund';
import {
  CardPaymentGateway,
  OrderPaymentPort,
  PaymentRepository,
  PaypalGateway,
  RefundRepository,
} from '../domain/ports';

export interface RefundOrderItemsResult {
  refunds: Refund[];
  refundAmountMinorUnits: number;
  items: RefundItem[];
  orderStatus: 'paid' | 'delivered';
}

/**
 * Use case: refund money for some of the order items without cancelling the
 * order. Managers and administrators of the order's region only; the order
 * must be paid (or delivered).
 *
 * - The refund amount is computed from the refunded lines with the order
 *   discount allocated proportionally to their share of the subtotal.
 * - Across all refunds of the order, no more units of a product may be
 *   returned than were ordered, and no more money than was paid.
 * - The amount is distributed across the successful payments (FIFO over
 *   their remaining refundable capacity); every part goes back through the
 *   provider of that payment.
 * - The refunded goods go back to the warehouse.
 */
export class RefundOrderItems {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly orders: OrderPaymentPort,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    actor: Actor,
    input: { orderId: unknown; items: unknown; reason?: unknown },
  ): Promise<RefundOrderItemsResult> {
    const orderId = requireUuid(input.orderId, 'orderId');
    const requestedItems = validateRefundItems(input.items);
    const reason = normalizeReason(input.reason);

    const order = await this.orders.getRefundableOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canRefundOrderItems(actor, order.deliveryRegion)) {
      throw new ForbiddenError('access to the order is denied');
    }
    if (order.status !== 'paid' && order.status !== 'delivered') {
      throw new ConflictError(`order in status "${order.status}" cannot be refunded partially`);
    }

    // Item caps: no more units of a product than were ordered, across all refunds.
    const orderByProduct = new Map(order.items.map((item) => [item.productId, item]));
    const refundedQuantities = await this.refundedQuantities(orderId);
    for (const line of requestedItems) {
      const orderItem = orderByProduct.get(line.productId);
      if (!orderItem) {
        throw new NotFoundError(`product ${line.productId} is not in the order`);
      }
      const alreadyRefunded = refundedQuantities.get(line.productId) ?? 0;
      if (alreadyRefunded + line.quantity > orderItem.quantity) {
        throw new ConflictError(
          `cannot refund more units of product ${line.productId} than were ordered`,
        );
      }
    }

    // Money: refunded lines with the order discount allocated proportionally.
    const refundedSubtotal = requestedItems.reduce((sum, line) => {
      const orderItem = orderByProduct.get(line.productId)!;
      return sum + orderItem.unitPriceMinorUnits * line.quantity;
    }, 0);
    const refundAmount = computeRefundAmount(
      refundedSubtotal,
      order.subtotalMinorUnits,
      order.discountMinorUnits,
    );

    // Money cap: refunds in total may not exceed what was actually paid.
    const succeededPayments = await this.payments.listSucceededByOrderId(orderId);
    const paidMinorUnits = succeededPayments.reduce(
      (sum, payment) => sum + payment.amountMinorUnits,
      0,
    );
    const existingRefunds = await this.refunds.listByOrderId(orderId);
    const refundedMoney = existingRefunds
      .filter((refund) => refund.status === 'succeeded')
      .reduce((sum, refund) => sum + refund.amountMinorUnits, 0);
    if (refundedMoney + refundAmount > paidMinorUnits) {
      throw new ConflictError(
        `refund of ${formatAmount(refundAmount)} ${order.currency} exceeds the paid amount of ${formatAmount(paidMinorUnits)} ${order.currency}`,
      );
    }

    // Distribute the amount across the successful payments (FIFO capacity).
    const refundedFromPayment = new Map<string, number>();
    for (const refund of existingRefunds) {
      if (refund.status !== 'succeeded') {
        continue;
      }
      refundedFromPayment.set(
        refund.paymentId,
        (refundedFromPayment.get(refund.paymentId) ?? 0) + refund.amountMinorUnits,
      );
    }
    const capacity = succeededPayments.map((payment) => ({
      paymentId: payment.id,
      remainingMinorUnits:
        payment.amountMinorUnits - (refundedFromPayment.get(payment.id) ?? 0),
    }));
    const shares = distributeRefund(refundAmount, capacity);
    const distributed = shares.reduce((sum, share) => sum + share.amountMinorUnits, 0);
    if (distributed !== refundAmount) {
      throw new ConflictError(
        `refund of ${formatAmount(refundAmount)} ${order.currency} exceeds the paid amount of ${formatAmount(paidMinorUnits)} ${order.currency}`,
      );
    }

    // Refund every part through the provider of that payment.
    const paymentById = new Map(succeededPayments.map((payment) => [payment.id, payment]));
    const created: Refund[] = [];
    const operationId = randomUUID(); // one refund operation, several payment parts
    let allSucceeded = true;
    for (const share of shares) {
      const payment = paymentById.get(share.paymentId)!;
      const result =
        payment.method === 'card'
          ? await this.cardGateway.refund({
              orderId,
              transactionId: payment.transactionId ?? '',
              amountMinorUnits: share.amountMinorUnits,
              currency: order.currency,
            })
          : await this.paypalGateway.refund({
              orderId,
              captureId: payment.transactionId ?? '',
              amountMinorUnits: share.amountMinorUnits,
              currency: order.currency,
            });
      const refund: Refund = {
        id: randomUUID(),
        operationId,
        orderId,
        paymentId: payment.id,
        method: payment.method,
        status: result.status,
        amountMinorUnits: share.amountMinorUnits,
        currency: order.currency,
        reference: result.status === 'succeeded' ? result.refundId : null,
        failureReason: result.status === 'failed' ? result.reason : null,
        reason,
        items: requestedItems,
        createdAt: new Date(),
      };
      await this.refunds.save(refund);
      created.push(refund);
      if (result.status !== 'succeeded') {
        allSucceeded = false;
      }
    }
    if (!allSucceeded) {
      throw new ConflictError('refund failed at the payment gateway');
    }

    // The goods go back to the warehouse.
    await this.orders.releaseOrderItems(orderId, requestedItems);

    return {
      refunds: created,
      refundAmountMinorUnits: refundAmount,
      items: requestedItems,
      orderStatus: order.status,
    };
  }

  /** Units of each product already returned by succeeded partial refunds. */
  private async refundedQuantities(orderId: string): Promise<Map<string, number>> {
    const existingRefunds = await this.refunds.listByOrderId(orderId);
    // Records of one operation carry the same item list: count each operation once.
    const operations = new Map<string, RefundItem[]>();
    for (const refund of existingRefunds) {
      if (refund.status !== 'succeeded' || !refund.items) {
        continue;
      }
      if (!operations.has(refund.operationId)) {
        operations.set(refund.operationId, refund.items);
      }
    }
    const quantities = new Map<string, number>();
    for (const items of operations.values()) {
      for (const item of items) {
        quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
      }
    }
    return quantities;
  }
}

function normalizeReason(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  return raw.trim().slice(0, 500);
}
