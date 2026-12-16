import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor } from '../../shared/domain/actor';
import { businessRule, notFound, validation } from '../../shared/domain/errors';
import { assertPositiveInt, formatMoney, parseCurrency } from '../../shared/domain/money';
import { CardDetails, parsePaymentMethod, Payment, PaymentMethod } from '../domain/payment';
import { PaymentRepository } from '../domain/payment-repository';
import { CardPaymentGateway, OrdersPort, PayPalPort } from './ports';

export interface PaymentDto {
  id: string;
  orderId: string;
  method: string;
  amountKopecks: number;
  currency: string;
  status: string;
  cardLast4: string | null;
  approvalUrl: string | null;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export const toPaymentDto = (p: Payment): PaymentDto => ({
  id: p.id,
  orderId: p.orderId,
  method: p.method,
  amountKopecks: p.amountKopecks,
  currency: p.currency,
  status: p.status,
  cardLast4: p.cardLast4,
  approvalUrl: p.status === 'pending' ? p.approvalUrl : null,
  transactionId: p.transactionId,
  failureReason: p.failureReason,
  createdAt: p.createdAt.toISOString(),
});

export interface PayOrderCommand {
  /** Chosen by the customer; defaults to "card". */
  method?: unknown;
  /** Part of the order total to pay with this payment; defaults to the whole outstanding amount. */
  amountKopecks?: unknown;
  // card
  cardNumber?: unknown;
  expMonth?: unknown;
  expYear?: unknown;
  cvc?: unknown;
  // paypal
  payerEmail?: unknown;
}

/** What a single payment charges: a part (or all) of the outstanding amount of an order. */
interface PaymentRequest {
  orderId: string;
  amountKopecks: number;
  currency: string;
}

/** Strategy for one payment method. Runs inside the transaction that holds the order lock. */
interface PaymentMethodHandler {
  /** Validates input before any I/O; returns the function that performs the payment. */
  prepare(cmd: PayOrderCommand): (order: PaymentRequest, paymentId: string) => Promise<Payment>;
}

class CardHandler implements PaymentMethodHandler {
  constructor(
    private readonly gateway: CardPaymentGateway,
    private readonly clock: Clock,
  ) {}

  prepare(cmd: PayOrderCommand) {
    const card = CardDetails.create(
      { number: cmd.cardNumber, expMonth: cmd.expMonth, expYear: cmd.expYear, cvc: cmd.cvc },
      this.clock.now(),
    );
    return async (order: PaymentRequest, paymentId: string) => {
      const result = await this.gateway.charge(
        { amountKopecks: order.amountKopecks, currency: parseCurrency(order.currency) },
        card,
        paymentId,
      );
      return Payment.card({ id: paymentId, ...order, cardLast4: card.last4, result, now: this.clock.now() });
    };
  }
}

class PayPalHandler implements PaymentMethodHandler {
  constructor(
    private readonly paypal: PayPalPort,
    private readonly clock: Clock,
  ) {}

  prepare(cmd: PayOrderCommand) {
    if (cmd.payerEmail !== undefined && (typeof cmd.payerEmail !== 'string' || !cmd.payerEmail.includes('@'))) {
      throw validation('payerEmail is invalid');
    }
    const payerEmail = cmd.payerEmail as string | undefined;
    return async (order: PaymentRequest, paymentId: string) => {
      const checkout = await this.paypal.createCheckout({
        money: { amountKopecks: order.amountKopecks, currency: parseCurrency(order.currency) },
        reference: paymentId,
        payerEmail,
      });
      return Payment.paypal({ id: paymentId, ...order, ...checkout, now: this.clock.now() });
    };
  }
}

/**
 * Pays an order, fully or in parts, with the method chosen by the customer for this payment.
 * Several payments (possibly with different methods) may be made; the order becomes paid once
 * successful payments cover its total. A payment above the outstanding amount is rejected.
 * Card: charged immediately. PayPal: a pending payment with an approval URL; see CapturePayPalPayment.
 */
export class PayOrder {
  private readonly handlers: Record<PaymentMethod, PaymentMethodHandler>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    cardGateway: CardPaymentGateway,
    paypal: PayPalPort,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    clock: Clock,
  ) {
    this.handlers = { card: new CardHandler(cardGateway, clock), paypal: new PayPalHandler(paypal, clock) };
  }

  async execute(actor: Actor, orderId: string, cmd: PayOrderCommand): Promise<PaymentDto> {
    const pay = this.handlers[parsePaymentMethod(cmd.method)].prepare(cmd);
    if (cmd.amountKopecks !== undefined && cmd.amountKopecks !== null) assertPositiveInt(cmd.amountKopecks, 'amountKopecks');
    return this.tx.run(async () => {
      const order = await this.orders.getPayableOrder(orderId, actor);
      const amountKopecks = (cmd.amountKopecks as number | undefined) ?? order.remainingKopecks;
      if (amountKopecks > order.remainingKopecks) {
        throw businessRule(
          `payment of ${formatMoney(amountKopecks, order.currency)} exceeds the outstanding amount ${formatMoney(order.remainingKopecks, order.currency)}`,
        );
      }
      const payment = await pay({ orderId: order.orderId, amountKopecks, currency: order.currency }, this.ids.next());
      if (payment.isSuccessful) await this.orders.recordPayment(order.orderId, payment.amountKopecks);
      await this.payments.save(payment);
      return toPaymentDto(payment);
    });
  }
}

/** Completes a PayPal payment after the buyer approved it on PayPal's side. */
export class CapturePayPalPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly paypal: PayPalPort,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, paymentId: string): Promise<PaymentDto> {
    return this.tx.run(async () => {
      const found = await this.payments.findById(paymentId);
      if (!found || found.method !== 'paypal') throw notFound('payment not found');
      // Lock order first, then payment (same order as PayOrder) to avoid deadlocks.
      const order = await this.orders.getPayableOrder(found.orderId, actor);
      const payment = (await this.payments.findByIdForUpdate(paymentId))!;
      payment.assertPending();
      if (payment.amountKopecks > order.remainingKopecks) {
        // Other payments covered the order meanwhile: capturing would overpay it.
        payment.decline('amount exceeds the outstanding balance of the order', this.clock.now());
        await this.payments.save(payment);
        return toPaymentDto(payment);
      }
      const result = await this.paypal.capture(payment.providerReference!);
      if (result.approved) {
        payment.succeed(result.transactionId, this.clock.now());
        await this.orders.recordPayment(order.orderId, payment.amountKopecks);
      } else {
        payment.decline(result.reason, this.clock.now());
      }
      await this.payments.save(payment);
      return toPaymentDto(payment);
    });
  }
}
