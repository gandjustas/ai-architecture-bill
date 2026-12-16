import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import {
  Payment,
  PaymentMethod,
  validateCardNumber,
  validateChargeableAmount,
  validatePaypalAccount,
  validatePaymentMethod,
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
 * Use case: pay a pending order with the payment method chosen by the buyer.
 * The charge (and any later refund) happens in the order's currency.
 * Method-specific credentials are validated up front, then the call is
 * dispatched to the matching gateway port. The payment record is stored
 * regardless of the gateway outcome; the order becomes "paid" only after a
 * successful charge.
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
    input: { orderId: unknown; method: unknown; cardNumber?: unknown; paypalAccount?: unknown },
  ): Promise<PayOrderResult> {
    const orderId = requireUuid(input.orderId, 'orderId');
    const method = validatePaymentMethod(input.method);
    const credentials = validateCredentials(method, input);

    const order = await this.orders.getOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canPayOrder(actor, order.userId)) {
      throw new ForbiddenError('access to the order is denied');
    }
    if (order.status === 'paid') {
      throw new ConflictError('order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('order is cancelled and cannot be paid');
    }

    // Business rule: orders below the minimum charge amount cannot be paid.
    validateChargeableAmount(order.totalMinorUnits, order.currency);

    const result =
      credentials.kind === 'card'
        ? await this.cardGateway.charge({
            orderId,
            amountMinorUnits: order.totalMinorUnits,
            currency: order.currency,
            cardNumber: credentials.cardNumber,
          })
        : await this.paypalGateway.pay({
            orderId,
            amountMinorUnits: order.totalMinorUnits,
            currency: order.currency,
            accountEmail: credentials.accountEmail,
          });

    const payment: Payment = {
      id: randomUUID(),
      orderId,
      method,
      status: result.status,
      amountMinorUnits: order.totalMinorUnits,
      currency: order.currency,
      transactionId: externalReference(result),
      failureReason: result.status === 'failed' ? result.reason : null,
      createdAt: new Date(),
    };
    await this.payments.save(payment);

    if (result.status === 'succeeded') {
      await this.orders.markPaid(orderId);
    }

    return {
      payment,
      orderStatus: result.status === 'succeeded' ? 'paid' : order.status,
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
