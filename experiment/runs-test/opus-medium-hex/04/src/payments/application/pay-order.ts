import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor } from '../../shared/domain/actor';
import { notFound, validation } from '../../shared/domain/errors';
import { parseCurrency } from '../../shared/domain/money';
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
  // card
  cardNumber?: unknown;
  expMonth?: unknown;
  expYear?: unknown;
  cvc?: unknown;
  // paypal
  payerEmail?: unknown;
}

interface PayableOrder {
  orderId: string;
  amountKopecks: number;
  currency: string;
}

/** Strategy for one payment method. Runs inside the transaction that holds the order lock. */
interface PaymentMethodHandler {
  /** Validates input before any I/O; returns the function that performs the payment. */
  prepare(cmd: PayOrderCommand): (order: PayableOrder, paymentId: string) => Promise<Payment>;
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
    return async (order: PayableOrder, paymentId: string) => {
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
    return async (order: PayableOrder, paymentId: string) => {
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
 * Pays an unpaid order with the method chosen by the customer.
 * Card: charged immediately, order becomes paid on success.
 * PayPal: a pending payment with an approval URL is returned; see CapturePayPalPayment.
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
    return this.tx.run(async () => {
      const order = await this.orders.getPayableOrder(orderId, actor);
      const payment = await pay(order, this.ids.next());
      if (payment.isSuccessful) await this.orders.markOrderPaid(order.orderId);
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
      const result = await this.paypal.capture(payment.providerReference!);
      if (result.approved) {
        payment.succeed(result.transactionId, this.clock.now());
        await this.orders.markOrderPaid(order.orderId);
      } else {
        payment.decline(result.reason, this.clock.now());
      }
      await this.payments.save(payment);
      return toPaymentDto(payment);
    });
  }
}
