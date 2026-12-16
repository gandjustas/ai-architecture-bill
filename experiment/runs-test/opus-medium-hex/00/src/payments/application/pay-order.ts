import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor } from '../../shared/domain/actor';
import { CardDetails, Payment } from '../domain/payment';
import { PaymentRepository } from '../domain/payment-repository';
import { OrdersPort, PaymentGateway } from './ports';

export interface PaymentDto {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: string;
  cardLast4: string;
  transactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export const toPaymentDto = (p: Payment): PaymentDto => ({
  id: p.id,
  orderId: p.orderId,
  amountKopecks: p.amountKopecks,
  status: p.status,
  cardLast4: p.cardLast4,
  transactionId: p.gatewayTransactionId,
  failureReason: p.failureReason,
  createdAt: p.createdAt.toISOString(),
});

export interface PayOrderCommand {
  cardNumber: unknown;
  expMonth: unknown;
  expYear: unknown;
  cvc: unknown;
}

/** Charges the card for an unpaid order; on success the order becomes paid. */
export class PayOrder {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly gateway: PaymentGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, cmd: PayOrderCommand): Promise<PaymentDto> {
    const card = CardDetails.create(
      { number: cmd.cardNumber, expMonth: cmd.expMonth, expYear: cmd.expYear, cvc: cmd.cvc },
      this.clock.now(),
    );
    return this.tx.run(async () => {
      const order = await this.orders.getPayableOrder(orderId, actor);
      const paymentId = this.ids.next();
      const result = await this.gateway.charge(order.amountKopecks, card, paymentId);
      const base = { id: paymentId, orderId: order.orderId, amountKopecks: order.amountKopecks, cardLast4: card.last4, now: this.clock.now() };
      const payment = result.approved
        ? Payment.succeeded({ ...base, transactionId: result.transactionId })
        : Payment.declined({ ...base, reason: result.reason });
      if (payment.isSuccessful) await this.orders.markOrderPaid(order.orderId);
      await this.payments.save(payment);
      return toPaymentDto(payment);
    });
  }
}
