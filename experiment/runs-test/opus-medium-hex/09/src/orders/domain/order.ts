import { Actor, canInRegion } from '../../shared/domain/actor';
import { DeliveryAddress, parseDeliveryAddress } from './delivery-address';
import { businessRule, conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, Currency, formatMoney, Kopecks, parseCurrency } from '../../shared/domain/money';
import { Discount, parsePromoCode, priceOrder } from './pricing';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  productName: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
}

/** A line priced in some currency, before it becomes part of an order. */
export interface PricedLine extends OrderLine {
  currency: string;
}

/** Domain rule: one order (and one cart) holds goods in a single currency. */
export function assertSingleCurrency(currencies: string[]): Currency | null {
  const distinct = [...new Set(currencies)];
  if (distinct.length > 1) {
    throw conflict(`products in different currencies (${distinct.join(', ')}) cannot be mixed in one order`);
  }
  return distinct.length === 1 ? parseCurrency(distinct[0]) : null;
}

/** Business rule: smallest order total that may be paid, in minor units (100 RUB or 2 USD / 2 EUR). */
export const MIN_PAYABLE_TOTAL: Record<Currency, Kopecks> = { RUB: 100_00, USD: 2_00, EUR: 2_00 };

export interface OrderProps {
  id: string;
  customerId: string;
  currency: Currency;
  status: OrderStatus;
  lines: OrderLine[];
  /** Null only for legacy orders placed before addresses were collected. */
  deliveryAddress: DeliveryAddress | null;
  /** Promo code entered at checkout (normalized), if any. */
  promoCode: string | null;
  /** Discount fixed when the order was placed; the order total is the subtotal minus this discount. */
  discount: Discount | null;
  /** Sum of successful payments received so far (never more than the total). */
  paidKopecks: Kopecks;
  /** Set when warehouse staff start assembling the order; after that it cannot be cancelled. */
  assemblyStartedAt: Date | null;
  /** Reason given by whoever cancelled the order. */
  cancellationReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const MAX_CANCELLATION_REASON_LENGTH = 500;

/** Cancellation reason is mandatory free text supplied by the canceller. */
export function parseCancellationReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason) throw validation('cancellation reason is required');
  if (reason.length > MAX_CANCELLATION_REASON_LENGTH) {
    throw validation(`cancellation reason must be at most ${MAX_CANCELLATION_REASON_LENGTH} characters`);
  }
  return reason;
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(params: {
    id: string;
    customerId: string;
    lines: PricedLine[];
    deliveryAddress: unknown;
    promoCode?: unknown;
    now: Date;
  }): Order {
    if (params.lines.length === 0) throw validation('order must contain at least one item');
    const currency = assertSingleCurrency(params.lines.map((l) => l.currency))!;
    for (const line of params.lines) {
      assertPositiveInt(line.quantity, 'quantity');
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
    }
    const deliveryAddress = parseDeliveryAddress(params.deliveryAddress);
    const promoCode = parsePromoCode(params.promoCode);
    const subtotal = params.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
    const { discount } = priceOrder(subtotal, currency, promoCode);
    return new Order({
      id: params.id,
      customerId: params.customerId,
      currency,
      status: 'pending_payment',
      lines: params.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        unitPriceKopecks: l.unitPriceKopecks,
        quantity: l.quantity,
      })),
      deliveryAddress,
      promoCode,
      discount,
      paidKopecks: 0,
      assemblyStartedAt: null,
      cancellationReason: null,
      createdAt: params.now,
      updatedAt: params.now,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({
      ...props,
      lines: props.lines.map((l) => ({ ...l })),
      discount: props.discount && { ...props.discount },
      deliveryAddress: props.deliveryAddress && { ...props.deliveryAddress },
    });
  }

  get id() {
    return this.props.id;
  }
  get customerId() {
    return this.props.customerId;
  }
  get currency() {
    return this.props.currency;
  }
  get status() {
    return this.props.status;
  }
  get lines(): OrderLine[] {
    return this.props.lines.map((l) => ({ ...l }));
  }
  get assemblyStartedAt() {
    return this.props.assemblyStartedAt;
  }
  get isAssemblyStarted(): boolean {
    return this.props.assemblyStartedAt !== null;
  }
  get cancellationReason() {
    return this.props.cancellationReason;
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get updatedAt() {
    return this.props.updatedAt;
  }
  /** Sum of "price x quantity" over all lines, before discount. */
  get subtotalKopecks(): Kopecks {
    return this.props.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
  }
  get deliveryAddress(): DeliveryAddress | null {
    return this.props.deliveryAddress && { ...this.props.deliveryAddress };
  }
  /** Delivery region (from the delivery address). */
  get region(): string | null {
    return this.props.deliveryAddress?.region ?? null;
  }
  get promoCode() {
    return this.props.promoCode;
  }
  get discount(): Discount | null {
    return this.props.discount && { ...this.props.discount };
  }
  get discountKopecks(): Kopecks {
    return this.props.discount?.amountKopecks ?? 0;
  }
  /** Amount to pay (and to refund): subtotal minus discount. Minimum-payment rule uses it too. */
  get totalKopecks(): Kopecks {
    return this.subtotalKopecks - this.discountKopecks;
  }
  get paidKopecks(): Kopecks {
    return this.props.paidKopecks;
  }
  /** What is still to be paid. */
  get remainingKopecks(): Kopecks {
    return this.totalKopecks - this.props.paidKopecks;
  }

  isOwnedBy(actor: Actor): boolean {
    return actor.userId === this.props.customerId;
  }

  /** Customers see their own orders; managers and admins see orders delivered to their region. */
  isVisibleTo(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.view_all', this.region);
  }

  /** Customers cancel their own orders; managers and admins cancel orders of their region. */
  isCancellableBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.cancel_any', this.region);
  }

  /** Staff operation (delivery, assembly) allowed only within the staff member's region. */
  allowsStaffAction(actor: Actor, permission: 'orders.deliver' | 'orders.assemble'): boolean {
    return canInRegion(actor, permission, this.region);
  }

  /**
   * An order (paid or not) can be cancelled only while its assembly has not started.
   * The reason is mandatory. Returns whether the money must be refunded (the order had been paid).
   */
  cancel(reason: unknown, now: Date): { refundRequired: boolean; reason: string } {
    if (this.props.status === 'cancelled') throw conflict('order is already cancelled');
    if (this.props.status === 'delivered') throw conflict('delivered order cannot be cancelled');
    if (this.isAssemblyStarted) throw conflict('order cannot be cancelled: assembly has already started');
    const cancellationReason = parseCancellationReason(reason);
    // Every successful payment (full or partial) must be returned.
    const refundRequired = this.props.paidKopecks > 0;
    this.props.status = 'cancelled';
    this.props.cancellationReason = cancellationReason;
    this.props.updatedAt = now;
    return { refundRequired, reason: cancellationReason };
  }

  /** Marks that the warehouse started assembling the order (paid or awaiting payment). */
  startAssembly(now: Date): void {
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be assembled');
    if (this.props.status === 'delivered') throw conflict('order is already delivered');
    if (this.isAssemblyStarted) throw conflict('assembly has already started');
    this.props.assemblyStartedAt = now;
    this.props.updatedAt = now;
  }

  /** Only a paid order can be handed over to the customer. */
  markDelivered(now: Date): void {
    if (this.props.status === 'delivered') throw conflict('order is already delivered');
    if (this.props.status !== 'paid') throw conflict('only a paid order can be delivered');
    this.props.status = 'delivered';
    this.props.updatedAt = now;
  }

  assertPayable(): void {
    if (this.props.status === 'paid' || this.props.status === 'delivered') throw conflict('order is already paid');
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be paid');
    const minimum = MIN_PAYABLE_TOTAL[this.props.currency];
    if (this.totalKopecks < minimum) {
      throw businessRule(
        `order total ${formatMoney(this.totalKopecks, this.props.currency)} is below the minimum payable amount ${formatMoney(minimum, this.props.currency)}`,
      );
    }
  }

  /**
   * Overpayment is forbidden: a payment may not exceed the outstanding amount.
   * Partial payments of any positive amount are allowed.
   */
  assertCanAccept(amountKopecks: unknown): asserts amountKopecks is number {
    this.assertPayable();
    assertPositiveInt(amountKopecks, 'amountKopecks');
    if (amountKopecks > this.remainingKopecks) {
      throw businessRule(
        `payment of ${formatMoney(amountKopecks, this.props.currency)} exceeds the outstanding amount ${formatMoney(this.remainingKopecks, this.props.currency)}`,
      );
    }
  }

  /** Registers a successful payment; the order becomes paid once payments cover the total. */
  recordPayment(amountKopecks: number, now: Date): { fullyPaid: boolean } {
    this.assertCanAccept(amountKopecks);
    this.props.paidKopecks += amountKopecks;
    if (this.props.paidKopecks >= this.totalKopecks) this.props.status = 'paid';
    this.props.updatedAt = now;
    return { fullyPaid: this.props.status === 'paid' };
  }

  /** Pays the whole outstanding amount at once. */
  markPaid(now: Date): void {
    this.assertPayable();
    this.recordPayment(this.remainingKopecks, now);
  }
}
