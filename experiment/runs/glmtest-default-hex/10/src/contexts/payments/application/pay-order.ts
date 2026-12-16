import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import {
  Payment,
  PaymentMethod,
  formatAmount,
  validateCardNumber,
  validateChargeableAmount,
  validatePaypalAccount,
  validatePaymentMethod,
  validatePositiveAmount,
} from '../domain/payment';
import {
  CardChargeResult,
  OrderPaymentPort,
  PayableOrderStatus,
  PaypalPaymentResult,
  CardPaymentGateway,
  PaymentRepository,
  PaypalGateway,
} from '../domain/ports';

export interface PayOrderResult {
  payment: Payment;
  orderStatus: PayableOrderStatus;
  paidMinorUnits: number;
  remainingMinorUnits: number;
}

interface CardCredentials {
  kind: 'card';
  cardNumber: string;
}

interface PaypalCredentials {
  kind: 'paypal';
  accountEmail: string;
}

/**
 * Use case: pay a pending order, wholly or in parts.
 *
 * - The buyer may send several payments, even with different methods; each
 *   one is recorded separately.
 * - The order becomes "paid" as soon as the sum of successful payments
 *   reaches the order total; overpayment is forbidden.
 * - When no amount is sent, the remaining balance is charged in full.
 * - The charge (and any later refund) happens in the order's currency.
 * - The payment record is stored regardless of the gateway outcome.
 */
export class PayOrder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly orders: OrderPaymentPort,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    actor: Actor,
    input: {
      orderId: unknown;
      method: unknown;
      cardNumber?: unknown;
      paypalAccount?: unknown;
      amountMinorUnits?: unknown;
    },
  ): Promise<PayOrderResult> {
    const orderId = requireUuid(input.orderId, 'orderId');
    const method = validatePaymentMethod(input.method);
    const credentials = validateCredentials(method, input);

    const order = await this.orders.getOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canPayOrder(actor, order.userId, order.deliveryRegion)) {
      throw new ForbiddenError('access to the order is denied');
    }
    if (order.status === 'paid') {
      throw new ConflictError('order is already paid');
    }
    if (order.status !== 'pending') {
      throw new ConflictError(`order in status "${order.status}" cannot be paid`);
    }

    // Business rule: orders below the minimum charge amount cannot be paid.
    validateChargeableAmount(order.totalMinorUnits, order.currency);

    const succeededPayments = await this.payments.listSucceededByOrderId(orderId);
    const paidMinorUnits = succeededPayments.reduce(
      (sum, payment) => sum + payment.amountMinorUnits,
      0,
    );
    const remainingMinorUnits = order.totalMinorUnits - paidMinorUnits;
    if (remainingMinorUnits <= 0) {
      throw new ConflictError('order is already paid');
    }

    const amount =
      input.amountMinorUnits === undefined || input.amountMinorUnits === null
        ? remainingMinorUnits // no amount sent: pay off the remaining balance
        : validatePositiveAmount(input.amountMinorUnits);
    if (amount > remainingMinorUnits) {
      throw new ConflictError(
        `payment of ${formatAmount(amount)} ${order.currency} exceeds the remaining amount of ${formatAmount(remainingMinorUnits)} ${order.currency}`,
      );
    }

    const result =
      credentials.kind === 'card'
        ? await this.cardGateway.charge({
            orderId,
            amountMinorUnits: amount,
            currency: order.currency,
            cardNumber: credentials.cardNumber,
          })
        : await this.paypalGateway.pay({
            orderId,
            amountMinorUnits: amount,
            currency: order.currency,
            accountEmail: credentials.accountEmail,
          });

    const payment: Payment = {
      id: randomUUID(),
      orderId,
      method,
      status: result.status,
      amountMinorUnits: amount,
      currency: order.currency,
      transactionId: externalReference(result),
      failureReason: result.status === 'failed' ? result.reason : null,
      createdAt: new Date(),
    };
    await this.payments.save(payment);

    let orderStatus: PayableOrderStatus = order.status;
    let paid = paidMinorUnits;
    if (result.status === 'succeeded') {
      paid = paidMinorUnits + amount;
      if (paid >= order.totalMinorUnits) {
        await this.orders.markPaid(orderId);
        orderStatus = 'paid';
      }
    }

    return {
      payment,
      orderStatus,
      paidMinorUnits: paid,
      remainingMinorUnits: order.totalMinorUnits - paid,
    };
  }
}

function validateCredentials(
  method: PaymentMethod,
  input: { cardNumber?: unknown; paypalAccount?: unknown },
): CardCredentials | PaypalCredentials {
  if (method === 'card') {
    return { kind: 'card', cardNumber: validateCardNumber(input.cardNumber) };
  }
  return { kind: 'paypal', accountEmail: validatePaypalAccount(input.paypalAccount) };
}

function externalReference(result: CardChargeResult | PaypalPaymentResult): string | null {
  if (result.status === 'failed') {
    return null;
  }
  return 'transactionId' in result ? result.transactionId : result.captureId;
}
